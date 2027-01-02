const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const { openStore } = require('../service/store.cjs')
const { backupStore, restoreStore } = require('../service/backup.cjs')

const options = { childId: 'demo-child', deviceId: 'demo-device', serviceStopped: true }
function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'klodik-backup-test-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const source = path.join(directory, 'source.sqlite')
  const destination = path.join(directory, 'backup.sqlite')
  const restored = path.join(directory, 'restored.sqlite')
  const store = openStore(source, options)
  store.applyAssignment({ id: 'demo-reading', childId: options.childId, source: 'parent', version: 1, title: 'Прочитай рассказ', text: 'Найди главную мысль вымышленного рассказа.', dueAt: null, cancelled: false })
  const attempt = store.recordAttempt({ assignmentId: 'demo-reading', version: 1, outcome: 'passed', attemptId: 'demo-attempt' })
  store.reserveRequest('2027-01-01', 1)
  store.saveScreenTime({ profileId: 'study', day: '2027-01-01', ms: 0, polledAt: '2027-01-01T10:00:00.000Z' })
  const pending = store.pending()
  store.close()
  return { directory, source, destination, restored, attempt, pending }
}

test('checked backup and restore preserve plan, attempts, unsent queue and request reservations', t => {
  const f = fixture(t)
  const original = fs.readFileSync(f.source)
  const result = backupStore(f.source, f.destination, options)
  assert.equal(result.assignments, 1)
  assert.equal(result.attempts, 1)
  assert.equal(result.pending, 2)
  assert.deepEqual(fs.readFileSync(f.source), original)
  restoreStore(f.destination, f.restored, options)
  const store = openStore(f.restored, options)
  try {
    assert.equal(store.listAssignments().length, 1)
    assert.deepEqual(store.getAttempt('demo-attempt'), f.attempt)
    assert.deepEqual(store.pending(), f.pending)
    assert.equal(store.reserveRequest('2027-01-01', 1), false)
    assert.equal(store.listScreenTime()[0].ms, 0)
  } finally { store.close() }
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(f.destination).mode & 0o777, 0o600)
    assert.equal(fs.statSync(f.restored).mode & 0o777, 0o600)
  }
  assert.ok(fs.readdirSync(f.directory).every(name => !name.startsWith('.klodik-backup-')))
})

test('copy requires a stopped-service assertion and the expected database identity', t => {
  const f = fixture(t)
  assert.throws(() => backupStore(f.source, f.destination, { ...options, serviceStopped: false }), /Stop the service/)
  assert.throws(() => restoreStore(f.source, f.restored, { ...options, childId: 'other-child' }), /identity/)
  assert.throws(() => backupStore(f.source, f.destination, { ...options, deviceId: 'other-device' }), /identity/)
  assert.equal(fs.existsSync(f.destination), false)
  assert.equal(fs.existsSync(f.restored), false)
})

test('restore rejects corruption without creating a destination', t => {
  const f = fixture(t)
  backupStore(f.source, f.destination, options)
  fs.writeFileSync(f.destination, Buffer.from('not a SQLite database'))
  assert.throws(() => restoreStore(f.destination, f.restored, options))
  assert.equal(fs.existsSync(f.restored), false)
  assert.ok(fs.readdirSync(f.directory).every(name => !name.startsWith('.klodik-backup-')))
})

test('existing files and a source path cannot be overwritten', t => {
  const f = fixture(t)
  const marker = Buffer.from('existing destination')
  fs.writeFileSync(f.destination, marker)
  assert.throws(() => backupStore(f.source, f.destination, options), /new/)
  assert.deepEqual(fs.readFileSync(f.destination), marker)
  const original = fs.readFileSync(f.source)
  assert.throws(() => restoreStore(f.source, f.source, options), /new/)
  assert.deepEqual(fs.readFileSync(f.source), original)
})

test('a structurally valid SQLite file with an unrelated queued child is rejected', t => {
  const f = fixture(t)
  const db = new DatabaseSync(f.source)
  const row = db.prepare('SELECT id,body FROM outbox LIMIT 1').get()
  const body = JSON.parse(row.body)
  body.childId = 'other-child'
  db.prepare('UPDATE outbox SET body=? WHERE id=?').run(JSON.stringify(body), row.id)
  db.close()
  assert.throws(() => backupStore(f.source, f.destination, options), /identity/)
  assert.equal(fs.existsSync(f.destination), false)
})

test('unsupported schema versions and dangling foreign keys are rejected', t => {
  const f = fixture(t)
  const db = new DatabaseSync(f.source)
  db.exec('PRAGMA user_version=9')
  assert.throws(() => backupStore(f.source, f.destination, options), /version/)
  db.exec('PRAGMA user_version=2; PRAGMA foreign_keys=OFF; DELETE FROM assignments')
  db.close()
  assert.throws(() => restoreStore(f.source, f.restored, options), /integrity/)
  assert.equal(fs.existsSync(f.destination), false)
  assert.equal(fs.existsSync(f.restored), false)
})
