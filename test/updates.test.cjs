const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { createUpdates } = require('../app/updates.cjs')

test('stable channel downloads once and installs at quit', async () => {
  const updater = new EventEmitter()
  const states = []
  const updates = createUpdates(updater, true, value => states.push(value.state))
  assert.equal(updater.allowPrerelease, false)
  assert.equal(updater.allowDowngrade, false)
  assert.equal(updater.autoInstallOnAppQuit, true)
  assert.equal(updater.autoDownload, true)
  updater.checkForUpdates = async () => {
    const next = { version: '1.2.3' }
    updater.emit('update-available', next)
    return { downloadPromise: Promise.resolve().then(() => updater.emit('update-downloaded', next)) }
  }
  await Promise.all([updates.check(), updates.check()])
  await updates.check()
  assert.deepEqual(states, ['checking', 'downloading', 'ready'])
  assert.equal(updates.status().version, '1.2.3')
})

test('ad hoc macOS build can check but cannot auto-install', async () => {
  const updater = new EventEmitter()
  const updates = createUpdates(updater, false, () => {})
  assert.equal(updater.autoDownload, false)
  assert.equal(updater.autoInstallOnAppQuit, false)
  updater.checkForUpdates = async () => {
    updater.emit('update-available', { version: '2.0.0' })
    return {}
  }
  await updates.check()
  assert.equal(updates.status().state, 'manual')
})

test('failed download is retryable, errors are not sent to the UI', async () => {
  const updater = new EventEmitter()
  const updates = createUpdates(updater, true, () => {})
  updater.checkForUpdates = async () => ({ downloadPromise: Promise.reject(Error('private details')) })
  await updates.check()
  assert.deepEqual(updates.status(), { state: 'error', version: undefined })
  updater.checkForUpdates = async () => {
    updater.emit('update-not-available')
    return {}
  }
  await updates.check()
  assert.equal(updates.status().state, 'current')
})

test('development mode does not contact the release provider', async () => {
  const updates = createUpdates(null, false, () => assert.fail())
  await updates.check()
  assert.equal(updates.status().state, 'development')
})
