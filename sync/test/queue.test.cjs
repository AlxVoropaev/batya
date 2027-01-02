const { test } = require('node:test')
const assert = require('node:assert/strict')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { openParentStore } = require('../parent-store.cjs')
const { createParentSync } = require('../parent-sync.cjs')
const { createServiceSync } = require('../service-sync.cjs')
const { openStore } = require('../../service/store.cjs')
const { createEmulatorClient } = require('../client.cjs')
const assignment = (v = 1, cancelled = false) => ({ id: 'read-01', childId: 'demo-child', source: 'parent', version: v, title: 'Прочитай рассказ', text: 'Прочитай первую страницу и объясни поступок героя.', dueAt: null, cancelled })
const progress = (outcome = 'received', v = 1, n = 0) => ({ assignmentId: 'read-01', childId: 'demo-child', deviceId: 'demo-laptop', version: v, attemptNo: n, outcome })
function fixture(t) {
  const path = mkdtempSync(join(tmpdir(), 'klodik-sync-'))
  t.after(() => rmSync(path, { recursive: true, force: true }))
  return path
}
test('parent queue is durable and a newer cancellation supersedes an unsent revision', t => {
  const path = join(fixture(t), 'parent.db')
  let store = openParentStore(path)
  assert.equal(store.queueAssignment(assignment()), true)
  assert.equal(store.queueAssignment(assignment()), false)
  store.close()
  store = openParentStore(path)
  assert.deepEqual(store.pending().map(x => x.assignment), [assignment()])
  store.queueAssignment(assignment(2, true))
  assert.equal(store.pending().length, 1)
  assert.equal(store.pending()[0].assignment.version, 2)
  store.applyAssignment(assignment())
  assert.equal(store.getAssignment('read-01').version, 2)
  assert.equal(store.pending().length, 1)
  assert.throws(() => store.queueAssignment({ ...assignment(2, true), text: 'Other revision' }))
  store.applyAssignment(assignment(2, true))
  assert.equal(store.pending().length, 0)
  assert.equal(store.applyProgress(progress()), true)
  assert.equal(store.applyProgress(progress()), false)
  assert.equal(store.applyProgress(progress('passed', 1, 1)), true)
  assert.equal(store.listProgress().length, 2)
  store.close()
})
test('outbox retry after a confirmed cloud write repeats the same document', async t => {
  const path = fixture(t)
  const parent = openParentStore(join(path, 'parent.db'))
  const service = openStore(join(path, 'service.db'), { childId: 'demo-child', deviceId: 'demo-laptop' })
  t.after(() => { parent.close(); service.close() })
  const cloud = new Map(), writes = []
  let fail = true
  const client = {
    async publishAssignment(value) { cloud.set(value.id, value) },
    async listAssignments() { return [...cloud.values()] },
    async listProgress() { return writes },
    async publishProgress(value) {
      writes.push(value)
      if (fail) { fail = false; throw new Error('Connection lost after write') }
    }
  }
  parent.queueAssignment(assignment())
  const ps = createParentSync({ client, store: parent })
  await ps.flush()
  const ss = createServiceSync({ client, store: service, childId: 'demo-child' })
  await assert.rejects(ss.reconcile(), /Connection lost/)
  assert.equal(service.pending().length, 1)
  await ss.reconcile()
  assert.equal(service.pending().length, 0)
  assert.deepEqual(writes, [progress(), progress()])
  service.recordAttempt({ assignmentId: 'read-01', version: 1, outcome: 'passed', attemptId: 'attempt-1' })
  await ss.flush()
  await ps.reconcile('demo-child')
  assert.equal(parent.listProgress().length, 2)
})
test('an emulator client refuses production projects and non-loopback configuration', () => {
  assert.throws(() => createEmulatorClient({ projectId: 'real-project', familyId: 'f' }), /Only demo/)
  assert.throws(() => createEmulatorClient({ familyId: 'f', authPort: 80 }), /port/)
  assert.throws(() => createEmulatorClient({ familyId: '../f' }), /identifier/)
})

test('reading questions survive local queue, cloud reconciliation and reopening', t => {
  const path = join(fixture(t), 'reading.db')
  const reading = { ...assignment(), kind: 'reading', questions: ['Что сделал герой?', 'Почему он так поступил?'] }
  let store = openParentStore(path)
  store.queueAssignment(reading)
  assert.deepEqual(store.pending()[0].assignment, reading)
  store.close()
  store = openParentStore(path)
  store.applyAssignment(reading)
  assert.deepEqual(store.listAssignments(), [reading])
  assert.equal(store.pending().length, 0)
  store.close()
})
