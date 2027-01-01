const { DatabaseSync } = require('node:sqlite')
const { assignment, progress, transition, progressId } = require('./model.cjs')

const ID = /^[A-Za-z0-9_-]{1,64}$/
const SCHEMA_VERSION = 2

function identifier(value) {
  if (typeof value !== 'string' || !ID.test(value)) throw Error('Invalid identifier')
  return value
}

function calendarDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) throw Error('Invalid day')
  return value
}

function openStore(path, { deviceId, childId }) {
  identifier(deviceId)
  identifier(childId)
  const db = new DatabaseSync(path)
  const transaction = callback => {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = callback()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  try {
    db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000')
    transaction(() => {
      const version = db.prepare('PRAGMA user_version').get().user_version
      if (version > SCHEMA_VERSION) throw Error('Database requires a newer service')
      if (version === 0) {
        db.exec(`
          CREATE TABLE identity (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), child_id TEXT NOT NULL, device_id TEXT NOT NULL);
          CREATE TABLE assignments (id TEXT PRIMARY KEY, version INTEGER NOT NULL, cancelled INTEGER NOT NULL, source TEXT NOT NULL, body TEXT NOT NULL);
          CREATE TABLE attempts (id TEXT PRIMARY KEY, assignment_id TEXT NOT NULL REFERENCES assignments(id), version INTEGER NOT NULL, attempt_no INTEGER NOT NULL, body TEXT NOT NULL, UNIQUE(assignment_id, version, attempt_no));
          CREATE TABLE progress (assignment_id TEXT PRIMARY KEY REFERENCES assignments(id), body TEXT NOT NULL);
          CREATE TABLE outbox (id TEXT PRIMARY KEY, body TEXT NOT NULL);
          CREATE TABLE screen_time (profile_id TEXT NOT NULL, day TEXT NOT NULL, ms INTEGER, polled_at TEXT NOT NULL, PRIMARY KEY (profile_id, day));
          PRAGMA user_version = 1;
        `)
      }
      if (version < 2) {
        db.exec('CREATE TABLE request_budget (day TEXT PRIMARY KEY, reserved INTEGER NOT NULL CHECK (reserved >= 0)); PRAGMA user_version = 2')
      }
      const identity = db.prepare('SELECT child_id, device_id FROM identity WHERE singleton = 1').get()
      if (identity && (identity.child_id !== childId || identity.device_id !== deviceId)) {
        throw Error('Database belongs to another child or device')
      }
      if (!identity) db.prepare('INSERT INTO identity VALUES (1, ?, ?)').run(childId, deviceId)
    })
  } catch (error) {
    db.close()
    throw error
  }

  const getAssignment = id => {
    identifier(id)
    const row = db.prepare('SELECT body FROM assignments WHERE id = ?').get(id)
    return row ? JSON.parse(row.body) : null
  }
  const publish = (record, source) => {
    db.prepare('INSERT INTO progress VALUES (?, ?) ON CONFLICT(assignment_id) DO UPDATE SET body=excluded.body')
      .run(record.assignmentId, JSON.stringify(record))
    if (source === 'parent') {
      db.prepare('INSERT INTO outbox VALUES (?, ?) ON CONFLICT(id) DO NOTHING')
        .run(progressId(record), JSON.stringify(record))
    }
  }

  return {
    applyAssignment(raw) {
      const incoming = assignment(raw)
      if (incoming.childId !== childId) throw Error('Assignment belongs to another child')
      return transaction(() => {
        if (transition(getAssignment(incoming.id), incoming) === 'ignore') return false
        db.prepare('INSERT INTO assignments VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET version=excluded.version, cancelled=excluded.cancelled, source=excluded.source, body=excluded.body')
          .run(incoming.id, incoming.version, Number(incoming.cancelled), incoming.source, JSON.stringify(incoming))
        publish(progress({ assignmentId: incoming.id, childId, deviceId, version: incoming.version, attemptNo: 0, outcome: 'received' }), incoming.source)
        return true
      })
    },
    listAssignments() {
      return db.prepare('SELECT body FROM assignments WHERE cancelled = 0 ORDER BY id').all().map(row => JSON.parse(row.body))
    },
    getAssignment,
    recordAttempt({ assignmentId, version, outcome, attemptId }) {
      identifier(assignmentId)
      identifier(attemptId)
      if (!Number.isSafeInteger(version) || version < 1 || !['retry', 'passed'].includes(outcome)) throw Error('Invalid attempt')
      return transaction(() => {
        const previous = db.prepare('SELECT assignment_id, version, body FROM attempts WHERE id = ?').get(attemptId)
        if (previous) {
          const record = JSON.parse(previous.body)
          if (previous.assignment_id !== assignmentId || previous.version !== version || record.outcome !== outcome) throw Error('Attempt identifier already used')
          return record
        }
        const item = getAssignment(assignmentId)
        if (!item || item.cancelled || item.version !== version) throw Error('Assignment is unavailable or changed')
        const attemptNo = db.prepare('SELECT COALESCE(MAX(attempt_no), 0) + 1 AS next FROM attempts WHERE assignment_id = ? AND version = ?').get(assignmentId, version).next
        const record = progress({ assignmentId, childId, deviceId, version, attemptNo, outcome })
        db.prepare('INSERT INTO attempts VALUES (?, ?, ?, ?, ?)').run(attemptId, assignmentId, version, attemptNo, JSON.stringify(record))
        publish(record, item.source)
        return record
      })
    },
    getProgress(id) {
      identifier(id)
      const row = db.prepare('SELECT body FROM progress WHERE assignment_id = ?').get(id)
      return row ? JSON.parse(row.body) : null
    },
    getAttempt(id) {
      identifier(id)
      const row = db.prepare('SELECT body FROM attempts WHERE id = ?').get(id)
      return row ? JSON.parse(row.body) : null
    },
    reserveRequest(day, limit) {
      calendarDay(day)
      if (!Number.isSafeInteger(limit) || limit < 0) throw Error('Invalid request limit')
      if (limit === 0) return false
      return db.prepare('INSERT INTO request_budget VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET reserved=request_budget.reserved + 1 WHERE request_budget.reserved < ?')
        .run(day, limit).changes > 0
    },
    pending(limit = 100) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw Error('Invalid queue limit')
      return db.prepare('SELECT id, body FROM outbox ORDER BY rowid LIMIT ?').all(limit)
        .map(row => ({ id: row.id, progress: JSON.parse(row.body) }))
    },
    ack(id) {
      if (typeof id !== 'string' || !id || id.length > 256) throw Error('Invalid queue identifier')
      return db.prepare('DELETE FROM outbox WHERE id = ?').run(id).changes > 0
    },
    saveScreenTime({ profileId, day, ms, polledAt }) {
      identifier(profileId)
      calendarDay(day)
      if ((ms !== null && (!Number.isSafeInteger(ms) || ms < 0)) || typeof polledAt !== 'string' ||
          !Number.isFinite(Date.parse(polledAt)) || new Date(polledAt).toISOString() !== polledAt) throw Error('Invalid screen time')
      return db.prepare('INSERT INTO screen_time VALUES (?, ?, ?, ?) ON CONFLICT(profile_id, day) DO UPDATE SET ms=excluded.ms, polled_at=excluded.polled_at WHERE excluded.polled_at > screen_time.polled_at')
        .run(profileId, day, ms, polledAt).changes > 0
    },
    listScreenTime() {
      return db.prepare('SELECT profile_id AS profileId, day, ms, polled_at AS polledAt FROM screen_time ORDER BY day, profile_id').all().map(row => ({ ...row }))
    },
    close() { db.close() }
  }
}

module.exports = { openStore }
