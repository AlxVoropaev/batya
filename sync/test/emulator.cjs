const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { createEmulatorClient } = require('../client.cjs')
const { openParentStore } = require('../parent-store.cjs')
const { createParentSync } = require('../parent-sync.cjs')
const { createServiceSync } = require('../service-sync.cjs')
const { openStore } = require('../../service/store.cjs')
const { publishStoredScreenTime } = require('../screen-time.cjs')

const projectId = 'demo-klodik-local'
const password = 'ExampleTest2027!'
async function provision(email) {
  const response = await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-local-key', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password, returnSecureToken: true })
  })
  assert.equal(response.status, 200, 'Auth emulator must be running')
  return response.json()
}
async function eventually(fn) {
  const until = Date.now() + 10000
  let error
  while (Date.now() < until) {
    try { return await fn() } catch (e) { error = e; await new Promise(resolve => setTimeout(resolve, 50)) }
  }
  throw error
}

test('two closed sessions exchange one assignment and result through the local emulators', { timeout: 60000 }, async t => {
  const suffix = randomUUID().replaceAll('-', '')
  const familyId = `sync-${suffix}`
  const parentEmail = `parent-${suffix}@example.test`
  const serviceEmail = `service-${suffix}@example.test`
  const parentAuth = await provision(parentEmail)
  const serviceAuth = await provision(serviceEmail)
  // Initial adult provisioning is test-only and cannot be performed by a desktop client.
  const initial = await fetch(`http://127.0.0.1:8080/v1/projects/${projectId}/databases/(default)/documents/families/${familyId}/members/${parentAuth.localId}`, {
    method: 'PATCH', headers: { 'content-type': 'application/json', authorization: 'Bearer owner' },
    body: JSON.stringify({ fields: { role: { stringValue: 'parent' }, active: { booleanValue: true }, deviceId: { nullValue: null } } })
  })
  assert.equal(initial.status, 200, 'Firestore emulator must be running with test provisioning enabled')
  const path = mkdtempSync(join(tmpdir(), 'klodik-sync-emulator-'))
  t.after(() => rmSync(path, { recursive: true, force: true }))
  const parentPath = join(path, 'parent.db'), servicePath = join(path, 'service.db')
  let parent = createEmulatorClient({ familyId }), service
  const store = openParentStore(parentPath)
  const assignment = { id: 'read-01', childId: 'demo-child', source: 'parent', version: 1, title: 'Прочитай рассказ', text: 'Объясни поступок героя.', dueAt: null, cancelled: false, kind: 'reading', questions: ['Что сделал герой?', 'Почему он так поступил?'] }
  let local = null, parentClosed = false, serviceClosed = true
  t.after(async () => {
    if (!parentClosed) await parent.close()
    if (service && !serviceClosed) await service.close()
    store.close()
    local?.close()
  })
  await parent.signIn(parentEmail, password)
  await parent.bindDevice({ id: 'demo-laptop', serviceUid: serviceAuth.localId, childIds: ['demo-child'] })
  store.queueAssignment(assignment)
  store.queueAssignment({ ...assignment, id: 'cancelled-offline' })
  store.queueAssignment({ ...assignment, id: 'cancelled-offline', version: 2, cancelled: true })
  await createParentSync({ client: parent, store }).flush()
  assert.equal(store.pending().length, 0)
  await parent.close(); parentClosed = true

  // The service opens after the parent's client has been closed.
  service = createEmulatorClient({ familyId }); serviceClosed = false
  await service.signIn(serviceEmail, password)
  local = openStore(servicePath, { childId: 'demo-child', deviceId: 'demo-laptop' })
  let sync = createServiceSync({ client: service, store: local, childId: 'demo-child' })
  await sync.reconcile()
  assert.deepEqual(local.getAssignment('read-01'), assignment)
  assert.equal(local.getAssignment('cancelled-offline').version, 2)
  assert.equal(local.listAssignments().length, 1)
  const received = local.getProgress('read-01')
  // A retry after a confirmed write uses the same immutable progress document.
  await service.publishProgress(received)
  local.recordAttempt({ assignmentId: 'read-01', version: 1, outcome: 'passed', attemptId: 'attempt-01' })
  await sync.flush()
  local.saveScreenTime({ profileId: 'study', day: '2001-02-01', ms: 0, polledAt: '2001-02-02T00:00:00.000Z' })
  local.saveScreenTime({ profileId: 'play', day: '2001-02-01', ms: null, polledAt: '2001-02-02T00:00:00.000Z' })
  const publishTime = () => publishStoredScreenTime({ client: service, store: local, childId: 'demo-child', deviceId: 'demo-laptop' })
  assert.deepEqual(await publishTime(), { published: 2, unchanged: 0 })
  assert.deepEqual(await publishTime(), { published: 0, unchanged: 2 })
  local.saveScreenTime({ profileId: 'study', day: '2001-02-01', ms: 120000, polledAt: '2001-02-03T00:00:00.000Z' })
  assert.deepEqual(await publishTime(), { published: 1, unchanged: 1 })
  assert.equal(await service.publishScreenTime({ childId: 'demo-child', deviceId: 'demo-laptop', profileId: 'study', day: '2001-02-01', ms: 0, polledAt: '2001-02-02T00:00:00.000Z' }), false)
  await service.close(); serviceClosed = true
  local.close(); local = null

  parent = createEmulatorClient({ familyId }); parentClosed = false
  await parent.signIn(parentEmail, password)
  const screenRows = await parent.listScreenTime('demo-child')
  assert.equal(screenRows.length, 2)
  assert.equal(screenRows.find(row => row.profileId === 'study').ms, 120000)
  assert.equal(screenRows.find(row => row.profileId === 'play').ms, null)
  let watchedTime = null
  const stopTime = parent.watchScreenTime({ childId: 'demo-child', onRows: rows => { watchedTime = rows } })
  await eventually(() => assert.equal(watchedTime?.length, 2))
  stopTime()
  const reports = []
  const stop = parent.watchProgress(value => reports.push(value))
  await eventually(() => assert.equal(reports.length, 3))
  stop()
  const parentSync = createParentSync({ client: parent, store })
  await parentSync.reconcile('demo-child')
  assert.equal(store.listProgress().length, 3)
  assert.equal(store.listProgress().filter(p => p.outcome === 'passed').length, 1)

  store.queueAssignment({ ...assignment, version: 2, cancelled: true })
  await parentSync.flush()
  await parent.close(); parentClosed = true
  service = createEmulatorClient({ familyId }); serviceClosed = false
  await service.signIn(serviceEmail, password)
  local = openStore(servicePath, { childId: 'demo-child', deviceId: 'demo-laptop' })
  sync = createServiceSync({ client: service, store: local, childId: 'demo-child' })
  const errors = []
  const running = createServiceSync({ client: service, store: local, childId: 'demo-child', onError: e => errors.push(e) })
  const stopService = running.start()
  await eventually(() => assert.equal(local.getAssignment('read-01').version, 2))
  stopService()
  await running.reconcile()
  assert.equal(local.listAssignments().length, 0)
  assert.equal(local.getProgress('read-01').outcome, 'received')
  assert.equal(errors.length, 0)

  parent = createEmulatorClient({ familyId }); parentClosed = false
  await parent.signIn(parentEmail, password)
  await parent.revokeDevice('demo-laptop')
  await assert.rejects(service.listAssignments('demo-child'), error => error.code === 'permission-denied')
  await assert.rejects(parent.publishProgress(received), error => error.code === 'permission-denied')
  await assert.rejects(parent.publishScreenTime({ ...screenRows[0], ms: 60000, polledAt: '2001-02-04T00:00:00.000Z' }), error => error.code === 'permission-denied')
})
