const { test } = require('node:test')
const assert = require('node:assert/strict')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { openStore } = require('../../service/store.cjs')
const { progressId } = require('../../service/model.cjs')
const { createServiceSync } = require('../service-sync.cjs')

const assignment = (id = 'reading', version = 1) => ({ id, childId: 'demo-child', source: 'parent', version, title: 'Прочитай рассказ', text: 'Объясни поступок героя.', dueAt: null, cancelled: false })
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
function fixture(t) {
  const path = mkdtempSync(join(tmpdir(), 'klodik-sync-resilience-'))
  const store = openStore(join(path, 'service.db'), { childId: 'demo-child', deviceId: 'demo-laptop' })
  t.after(() => { store.close(); rmSync(path, { recursive: true, force: true }) })
  return store
}
async function eventually(fn) {
  const end = Date.now() + 2000
  let error
  while (Date.now() < end) {
    try { return fn() } catch (e) { error = e; await sleep(20) }
  }
  throw error
}

test('resume recreates a disconnected subscription and sends an older offline result without blocking the next assignment', async t => {
  const store = fixture(t)
  store.applyAssignment(assignment())
  store.recordAttempt({ assignmentId: 'reading', version: 1, outcome: 'passed', attemptId: 'offline-attempt' })
  let online = false, subscriptions = 0, unsubscriptions = 0
  const cloudAssignments = [assignment('reading', 2), assignment('next')]
  const cloudProgress = new Map(), errors = []
  const client = {
    async listAssignments() {
      if (!online) throw new Error('Temporary outage')
      return cloudAssignments
    },
    watchAssignments() { subscriptions++; return () => { unsubscriptions++ } },
    async publishProgress(value) {
      assert.equal(online, true)
      const current = cloudAssignments.find(item => item.id === value.assignmentId)
      // Historical attempts remain valid history after an adult edits a task.
      assert.ok(value.version <= current.version)
      cloudProgress.set(progressId(value), value)
    }
  }
  const sync = createServiceSync({ client, store, childId: 'demo-child', onError: error => errors.push(error), refreshMs: 10000 })
  t.after(() => sync.stop())
  sync.start()
  await sync.idle()
  assert.equal(errors.length, 1)
  assert.equal(store.pending().length, 2)
  online = true
  assert.equal(await sync.resume(), true)
  assert.equal(subscriptions, 2)
  assert.equal(unsubscriptions, 1)
  assert.equal(store.pending().length, 0)
  assert.equal(cloudProgress.size, 4)
  assert.equal(cloudProgress.get('reading~1~1~demo-laptop').outcome, 'passed')
  assert.equal(store.getProgress('reading').version, 2)
  assert.equal(store.getProgress('reading').outcome, 'received')
  assert.deepEqual(store.listAssignments().map(item => item.id).sort(), ['next', 'reading'])
  store.recordAttempt({ assignmentId: 'next', version: 1, outcome: 'retry', attemptId: 'next-attempt' })
  await sync.flush()
  assert.equal(cloudProgress.get('next~1~1~demo-laptop').outcome, 'retry')
  sync.stop()
  assert.equal(await sync.resume(), false)
  assert.equal(unsubscriptions, 2)
})

test('periodic reconciliation recovers after an outage even when the listener emits no new event', async t => {
  const store = fixture(t)
  let online = false, calls = 0
  const errors = []
  const client = {
    async listAssignments() {
      calls++
      if (!online) throw new Error('No network')
      return [assignment()]
    },
    watchAssignments() { return () => {} },
    async publishProgress() {}
  }
  const sync = createServiceSync({ client, store, childId: 'demo-child', onError: error => errors.push(error), refreshMs: 100 })
  t.after(() => sync.stop())
  sync.start()
  await sync.idle()
  assert.equal(errors.length, 1)
  online = true
  await eventually(() => {
    assert.equal(store.getAssignment('reading')?.version, 1)
    assert.equal(store.pending().length, 0)
  })
  assert.ok(calls >= 2)
  sync.stop()
  await sync.idle()
})

test('a slow request does not build up timer refreshes while the computer is disconnected', async t => {
  const store = fixture(t)
  let calls = 0, finish
  const waiting = new Promise(resolve => { finish = resolve })
  const client = {
    async listAssignments() { calls++; return waiting },
    watchAssignments() { return () => {} },
    async publishProgress() {}
  }
  const sync = createServiceSync({ client, store, childId: 'demo-child', refreshMs: 100 })
  t.after(() => sync.stop())
  sync.start()
  await sleep(350)
  assert.equal(calls, 1)
  finish([])
  await sync.idle()
  sync.stop()
  await sleep(150)
  assert.equal(calls, 1)
})
