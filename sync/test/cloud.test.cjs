const test = require('node:test')
const assert = require('node:assert/strict')
const os = require('node:os')
const path = require('node:path')
const fs = require('node:fs')
const { createCloudClient, createEmulatorClient } = require('../client.cjs')
const { supportDir, cloudDir, readIdentity } = require('../cloud.cjs')

const projectId = 'klodik-test-fixture'
const web = { projectId, apiKey: 'example'.repeat(6), appId: '1:111:web:aaaa', familyId: 'sample' }

test('existing profiles retain their queues while new ones use the new name', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'klodik-profile-'))
  t.after(() => fs.rmSync(root, { force: true, recursive: true }))
  t.mock.method(os, 'homedir', () => root)
  const support = path.join(root, 'Library', 'Application Support')
  const previous = path.join(support, 'batya-cloud-test', projectId)
  fs.mkdirSync(previous, { recursive: true })
  assert.equal(cloudDir(projectId), previous)
  assert.equal(cloudDir('other-test'), path.join(support, 'klodik-cloud-test', 'other-test'))
  assert.equal(supportDir('admin-local'), path.join(support, 'klodik-admin-local'))
  fs.mkdirSync(path.join(support, 'batya-admin-local'))
  assert.equal(supportDir('admin-local'), path.join(support, 'batya-admin-local'))
})

test('a project cannot accidentally switch between emulator and cloud clients', () => {
  assert.throws(() => createEmulatorClient(web), /demo/)
  assert.throws(() => createCloudClient({ ...web, projectId: 'demo-local' }), /Invalid/)
  assert.throws(() => createCloudClient({ ...web, appId: 'abc' }), /Invalid/)
  const previous = process.env.FIRESTORE_EMULATOR_HOST
  try {
    process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080'
    assert.throws(() => createCloudClient(web), /emulator variables/)
  } finally {
    if (previous === undefined) delete process.env.FIRESTORE_EMULATOR_HOST
    else process.env.FIRESTORE_EMULATOR_HOST = previous
  }
})

test('only private Mac test profiles for the selected project and role are accepted', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'klodik-cloud-config-'))
  t.after(() => fs.rmSync(root, { force: true, recursive: true }))
  t.mock.method(os, 'homedir', () => root)
  assert.throws(() => cloudDir('../wrong'))
  assert.throws(() => cloudDir('demo-any'))
  const dir = cloudDir(projectId)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const file = path.join(dir, 'parent.json')
  const config = { ...web, role: 'parent', testOnly: true, childId: 'child', deviceId: 'device',
    email: 'parent@example.test', password: 'a'.repeat(36) }
  fs.writeFileSync(file, JSON.stringify(config), { mode: 0o600 })
  assert.equal(readIdentity('parent', projectId).familyId, 'sample')
  for (const diff of [{ role: 'service' }, { testOnly: false }, { projectId: 'other' }, { familyId: '../other' }]) {
    fs.writeFileSync(file, JSON.stringify({ ...config, ...diff }))
    assert.throws(() => readIdentity('parent', projectId))
  }
  fs.chmodSync(file, 0o644)
  assert.throws(() => readIdentity('parent', projectId), /permissions/)
})
