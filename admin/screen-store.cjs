const { DatabaseSync } = require('node:sqlite')
const { buildSummary } = require('../integrations/family-safety/reader.cjs')

const id = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value)
const instant = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value

function row(raw, childId) {
  if (!raw || Object.getPrototypeOf(raw) !== Object.prototype || Object.keys(raw).length !== 6 ||
      !['childId', 'deviceId', 'profileId', 'day', 'ms', 'polledAt'].every(key => Object.hasOwn(raw, key)) ||
      raw.childId !== childId || ![raw.childId, raw.deviceId, raw.profileId].every(id) ||
      typeof raw.day !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(raw.day) ||
      !instant(raw.day + 'T00:00:00.000Z') ||
      !(raw.ms === null || Number.isSafeInteger(raw.ms) && raw.ms >= 0) || !instant(raw.polledAt)) throw Error('Invalid screen time')
  return { ...raw }
}

function openScreenStore(filename) {
  const db = new DatabaseSync(filename)
  if (db.prepare('PRAGMA user_version').get().user_version > 1) { db.close(); throw Error('Screen cache requires a newer admin') }
  db.exec(`PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS screen_time (
      child_id TEXT NOT NULL, device_id TEXT NOT NULL, profile_id TEXT NOT NULL, day TEXT NOT NULL,
      ms INTEGER, polled_at TEXT NOT NULL, PRIMARY KEY(child_id,device_id,profile_id,day));
    CREATE TABLE IF NOT EXISTS screen_sync (child_id TEXT PRIMARY KEY, synced_at TEXT NOT NULL);
    PRAGMA user_version=1;`)
  let closed = false
  return {
    applyRows(childId, input, syncedAt = new Date().toISOString()) {
      if (!id(childId) || !Array.isArray(input) || input.length > 10000 || !instant(syncedAt)) throw Error('Invalid screen time response')
      const rows = input.map(value => row(value, childId))
      db.exec('BEGIN IMMEDIATE')
      try {
        const query = db.prepare(`INSERT INTO screen_time VALUES (?,?,?,?,?,?)
          ON CONFLICT(child_id,device_id,profile_id,day) DO UPDATE SET ms=excluded.ms,polled_at=excluded.polled_at
          WHERE excluded.polled_at > screen_time.polled_at AND (excluded.ms IS NOT NULL OR screen_time.ms IS NULL)`)
        for (const value of rows) query.run(value.childId, value.deviceId, value.profileId, value.day, value.ms, value.polledAt)
        db.prepare(`INSERT INTO screen_sync VALUES (?,?) ON CONFLICT(child_id) DO UPDATE SET synced_at=excluded.synced_at
          WHERE excluded.synced_at > screen_sync.synced_at`).run(childId, syncedAt)
        db.exec('COMMIT')
      } catch (error) { db.exec('ROLLBACK'); throw error }
    },
    summary(childId, { profiles = ['study', 'games'], now = new Date() } = {}) {
      if (!id(childId) || !Array.isArray(profiles) || !profiles.every(id)) throw Error('Invalid screen profiles')
      const saved = db.prepare(`SELECT profile_id AS profileId,day,ms,polled_at AS polledAt
        FROM screen_time WHERE child_id=? ORDER BY polled_at,device_id`).all(childId).map(value => ({ ...value }))
      // Replacement devices may report the same profile. A newer report supersedes the older one.
      const latest = new Map()
      for (const value of saved) latest.set(value.profileId + '/' + value.day, value)
      const allProfiles = [...new Set([...profiles, ...saved.map(value => value.profileId)])].slice(0, 32)
      const store = { listScreenTime: () => [...latest.values()] }
      const summary = buildSummary({ store, profiles: allProfiles.map((profileId, i) => ({ profileId, entityId: 'sensor.profile_' + i })), now })
      const sourceTimes = saved.map(value => value.polledAt).filter(value => Date.parse(value) <= +new Date(now) + 300000).sort()
      return {
        ...summary,
        lastSourcePoll: sourceTimes.at(-1) || null,
        lastSyncedAt: db.prepare('SELECT synced_at AS at FROM screen_sync WHERE child_id=?').get(childId)?.at || null
      }
    },
    close() { if (!closed) { db.close(); closed = true } }
  }
}

module.exports = { openScreenStore }
