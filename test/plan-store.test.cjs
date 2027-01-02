const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const { openStore } = require('../service/store.cjs')

const identity = { childId: 'demo-child', deviceId: 'demo-device' }
const assignment = (changes = {}) => ({ id: 'read-page', childId: identity.childId, source: 'parent', version: 1, title: 'Прочитай рассказ', text: 'Прочитай вымышленный рассказ и найди главную мысль.', dueAt: null, cancelled: false, ...changes })
function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'klodik-store-'))
  const filename = path.join(directory, 'service.sqlite')
  const opened = new Set()
  t.after(() => {
    for (const store of opened) {
      try { store.close() } catch {}
    }
    fs.rmSync(directory, { recursive: true, force: true })
  })
  return { filename, open(options = identity) { const store = openStore(filename, options); opened.add(store); return store } }
}

test('assignment and received acknowledgement survive restart without duplicating delivery', t => {
  const f = fixture(t)
  let store = f.open()
  assert.equal(store.applyAssignment(assignment()), true)
  const message = store.pending()[0]
  assert.deepEqual(message.progress, { assignmentId: 'read-page', ...identity, version: 1, attemptNo: 0, outcome: 'received' })
  store.close()
  store = f.open()
  assert.deepEqual(store.listAssignments(), [assignment()])
  assert.equal(store.applyAssignment(assignment()), false)
  assert.deepEqual(store.pending(), [message])
  assert.equal(store.ack(message.id), true)
  assert.equal(store.ack(message.id), false)
  assert.deepEqual(store.pending(), [])
})

test('versions, changed deadlines and cancellation replace the local plan', t => {
  const store = fixture(t).open()
  store.applyAssignment(assignment())
  const revised = assignment({ version: 2, dueAt: '2027-01-05T12:00:00.000Z' })
  store.applyAssignment(revised)
  assert.equal(store.applyAssignment(assignment()), false)
  assert.throws(() => store.applyAssignment({ ...revised, title: 'Другой рассказ' }))
  assert.deepEqual(store.getAssignment('read-page'), revised)
  store.applyAssignment(assignment({ version: 3, cancelled: true }))
  assert.deepEqual(store.listAssignments(), [])
  assert.equal(store.getProgress('read-page').version, 3)
  assert.throws(() => store.recordAttempt({ assignmentId: 'read-page', version: 3, outcome: 'passed', attemptId: 'attempt-a' }))
})

test('attempt idempotency survives restart and creates one outbound result', t => {
  const f = fixture(t)
  let store = f.open()
  store.applyAssignment(assignment())
  store.ack(store.pending()[0].id)
  const input = { assignmentId: 'read-page', version: 1, outcome: 'retry', attemptId: 'attempt-a' }
  const first = store.recordAttempt(input)
  assert.equal(first.attemptNo, 1)
  store.close()
  store = f.open()
  assert.deepEqual(store.recordAttempt(input), first)
  assert.deepEqual(store.getAttempt('attempt-a'), first)
  assert.equal(store.getAttempt('unknown-attempt'), null)
  assert.equal(store.pending().length, 1)
  assert.throws(() => store.recordAttempt({ ...input, outcome: 'passed' }))
  const second = store.recordAttempt({ ...input, attemptId: 'attempt-b', outcome: 'passed' })
  assert.equal(second.attemptNo, 2)
  assert.deepEqual(store.getProgress('read-page'), second)
})

test('late old-version attempt cannot complete a revised assignment', t => {
  const store = fixture(t).open()
  store.applyAssignment(assignment())
  const input = { assignmentId: 'read-page', version: 1, outcome: 'passed', attemptId: 'attempt-a' }
  const old = store.recordAttempt(input)
  store.applyAssignment(assignment({ version: 2 }))
  assert.deepEqual(store.recordAttempt(input), old)
  assert.throws(() => store.recordAttempt({ ...input, attemptId: 'attempt-b' }))
  assert.equal(store.getProgress('read-page').version, 2)
  assert.equal(store.getProgress('read-page').outcome, 'received')
})

test('received acknowledgement and assignment are committed atomically', t => {
  const f = fixture(t)
  const store = f.open()
  const other = new DatabaseSync(f.filename)
  other.exec("CREATE TRIGGER reject_outbox BEFORE INSERT ON outbox BEGIN SELECT RAISE(ABORT, 'test rejection'); END")
  assert.throws(() => store.applyAssignment(assignment()))
  assert.equal(store.getAssignment('read-page'), null)
  assert.equal(store.getProgress('read-page'), null)
  other.exec('DROP TRIGGER reject_outbox')
  assert.equal(store.applyAssignment(assignment()), true)
  other.close()
})

test('result failure rolls back the attempt and keeps numbering correct', t => {
  const f = fixture(t)
  const store = f.open()
  store.applyAssignment(assignment())
  const other = new DatabaseSync(f.filename)
  other.exec("CREATE TRIGGER reject_outbox BEFORE INSERT ON outbox BEGIN SELECT RAISE(ABORT, 'test rejection'); END")
  const input = { assignmentId: 'read-page', version: 1, outcome: 'passed', attemptId: 'attempt-a' }
  assert.throws(() => store.recordAttempt(input))
  assert.equal(store.getProgress('read-page').outcome, 'received')
  other.exec('DROP TRIGGER reject_outbox')
  assert.equal(store.recordAttempt(input).attemptNo, 1)
  assert.equal(store.pending().length, 2)
  other.close()
})

test('database identity prevents use by another child or device', t => {
  const f = fixture(t)
  const store = f.open()
  assert.throws(() => store.applyAssignment(assignment({ childId: 'other-child' })))
  store.close()
  assert.throws(() => f.open({ ...identity, childId: 'other-child' }))
  assert.throws(() => f.open({ ...identity, deviceId: 'other-device' }))
  assert.deepEqual(f.open().listAssignments(), [])
})

test('future database version is rejected without modifying its schema', t => {
  const f = fixture(t)
  const db = new DatabaseSync(f.filename)
  db.exec('PRAGMA user_version=9')
  db.close()
  assert.throws(() => f.open(), /newer service/)
  const read = new DatabaseSync(f.filename)
  assert.equal(read.prepare('PRAGMA user_version').get().user_version, 9)
  assert.deepEqual(read.prepare("SELECT name FROM sqlite_master WHERE type='table'").all(), [])
  read.close()
})

test('screen time replaces only older observations and distinguishes zero from missing', t => {
  const store = fixture(t).open()
  const sample = { profileId: 'study', day: '2027-01-01', ms: 0, polledAt: '2027-01-01T11:00:00.000Z' }
  assert.equal(store.saveScreenTime(sample), true)
  assert.equal(store.saveScreenTime({ ...sample, ms: 60000, polledAt: '2027-01-01T10:00:00.000Z' }), false)
  assert.deepEqual(store.listScreenTime(), [sample])
  const next = { ...sample, ms: 60000, polledAt: '2027-01-01T12:00:00.000Z' }
  assert.equal(store.saveScreenTime(next), true)
  const missing = { ...sample, profileId: 'games', ms: null }
  store.saveScreenTime(missing)
  assert.deepEqual(store.listScreenTime(), [missing, next])
  for (const bad of [{ day: '2027-02-31' }, { ms: -1 }, { ms: 1.5 }, { polledAt: 'later' }]) {
    assert.throws(() => store.saveScreenTime({ ...sample, ...bad }))
  }
})

test('Mojo assignments and attempts stay local and invalid operations leave queue intact', t => {
  const store = fixture(t).open()
  store.applyAssignment(assignment({ source: 'mojo' }))
  store.recordAttempt({ assignmentId: 'read-page', version: 1, outcome: 'retry', attemptId: 'attempt-a' })
  assert.equal(store.getProgress('read-page').outcome, 'retry')
  assert.deepEqual(store.pending(), [])
  assert.throws(() => store.recordAttempt({ assignmentId: 'read-page', version: 1, outcome: 'received', attemptId: 'bad' }))
  assert.throws(() => store.pending(0))
  assert.throws(() => store.getAssignment('../outside'))
})

test('daily request reservations survive restart, enforce zero and separate calendar days', t => {
  const f = fixture(t)
  let store = f.open()
  assert.equal(store.reserveRequest('2027-01-01', 0), false)
  assert.equal(store.reserveRequest('2027-01-01', 2), true)
  store.close()
  store = f.open()
  assert.equal(store.reserveRequest('2027-01-01', 2), true)
  assert.equal(store.reserveRequest('2027-01-01', 2), false)
  assert.equal(store.reserveRequest('2027-01-02', 2), true)
  assert.throws(() => store.reserveRequest('2027-02-31', 2))
  assert.throws(() => store.reserveRequest('2027-01-01', -1))
})

test('v1 databases migrate without losing assignments, attempts or outbound records', t => {
  const f = fixture(t)
  let store = f.open()
  store.applyAssignment(assignment())
  const attempt = store.recordAttempt({ assignmentId: 'read-page', version: 1, outcome: 'passed', attemptId: 'attempt-a' })
  const messages = store.pending()
  store.close()
  // The v1 schema is identical except for the daily request reservation table.
  const old = new DatabaseSync(f.filename)
  old.exec('DROP TABLE request_budget; PRAGMA user_version = 1')
  old.close()
  store = f.open()
  assert.deepEqual(store.getAssignment('read-page'), assignment())
  assert.deepEqual(store.getAttempt('attempt-a'), attempt)
  assert.deepEqual(store.pending(), messages)
  assert.equal(store.reserveRequest('2027-01-01', 1), true)
  assert.equal(store.reserveRequest('2027-01-01', 1), false)
  const check = new DatabaseSync(f.filename)
  assert.equal(check.prepare('PRAGMA user_version').get().user_version, 2)
  check.close()
})
