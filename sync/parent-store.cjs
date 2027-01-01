const { DatabaseSync } = require('node:sqlite')
const model = require('../service/model.cjs')

function progressId(p) {
  return `${p.assignmentId}~${p.version}~${p.attemptNo}~${p.deviceId}`
}
function openParentStore(path) {
  const db = new DatabaseSync(path)
  if (db.prepare('PRAGMA user_version').get().user_version > 1) { db.close(); throw new Error('Database requires a newer admin') }
  try { db.exec(`PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;
    BEGIN IMMEDIATE;
    CREATE TABLE IF NOT EXISTS assignments (id TEXT PRIMARY KEY, version INTEGER NOT NULL, payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS outbox (id TEXT PRIMARY KEY, assignment_id TEXT NOT NULL, version INTEGER NOT NULL, payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS progress (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
    PRAGMA user_version = 1;
    COMMIT;`) } catch (error) {
    try { db.exec('ROLLBACK') } catch {}
    db.close()
    throw error
  }
  let closed = false
  function transaction(fn) {
    if (closed) throw new Error('Store is closed')
    db.exec('BEGIN IMMEDIATE')
    try { const result = fn(); db.exec('COMMIT'); return result } catch (error) { db.exec('ROLLBACK'); throw error }
  }
  function get(id) {
    const row = db.prepare('SELECT payload FROM assignments WHERE id = ?').get(id)
    return row ? JSON.parse(row.payload) : null
  }
  function apply(value, queued) {
    const incoming = model.assignment(value)
    if (incoming.source !== 'parent') throw new TypeError('Only parent assignments are synchronized')
    return transaction(() => {
      const previous = get(incoming.id)
      const changed = model.transition(previous, incoming) === 'apply'
      if (changed) db.prepare('INSERT INTO assignments (id, version, payload) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET version=excluded.version,payload=excluded.payload').run(incoming.id, incoming.version, JSON.stringify(incoming))
      if (queued && changed) {
        // A newer revision supersedes all unsent revisions of the same assignment.
        db.prepare('DELETE FROM outbox WHERE assignment_id = ? AND version < ?').run(incoming.id, incoming.version)
        db.prepare('INSERT INTO outbox (id, assignment_id, version, payload) VALUES (?, ?, ?, ?)').run(`${incoming.id}~${incoming.version}`, incoming.id, incoming.version, JSON.stringify(incoming))
      }
      if (!queued) db.prepare('DELETE FROM outbox WHERE assignment_id = ? AND version <= ?').run(incoming.id, incoming.version)
      return changed
    })
  }
  return {
    queueAssignment(raw) { return apply(raw, true) },
    applyAssignment(raw) { return apply(raw, false) },
    getAssignment: get,
    listAssignments() { return db.prepare('SELECT payload FROM assignments ORDER BY id').all().map(row => JSON.parse(row.payload)) },
    pending(limit = 100) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 10000) throw new TypeError('Invalid queue limit')
      return db.prepare('SELECT id,payload FROM outbox ORDER BY rowid LIMIT ?').all(limit).map(row => ({ id: row.id, assignment: JSON.parse(row.payload) }))
    },
    ack(id) { db.prepare('DELETE FROM outbox WHERE id = ?').run(id) },
    applyProgress(raw) {
      const p = model.progress(raw)
      return transaction(() => {
        const key = progressId(p)
        const previous = db.prepare('SELECT payload FROM progress WHERE id = ?').get(key)
        const text = JSON.stringify(p)
        if (previous) {
          if (previous.payload !== text) throw new Error('Conflicting result')
          return false
        }
        db.prepare('INSERT INTO progress (id,payload) VALUES (?,?)').run(key, text)
        return true
      })
    },
    listProgress() { return db.prepare('SELECT payload FROM progress ORDER BY rowid').all().map(row => JSON.parse(row.payload)) },
    close() { if (!closed) { db.close(); closed = true } }
  }
}
module.exports = { openParentStore }
