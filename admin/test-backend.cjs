const path = require('node:path')
const { app } = require('electron')
const { openParentStore } = require('../sync/parent-store.cjs')
const { openScreenStore } = require('./screen-store.cjs')

const fixture = { offline: false, screenFailure: false, screenRows: [], bindings: [], revoked: [], backend: null, report(value) {
  this.backend.store.applyProgress(value)
  this.backend.onChange()
}, screenUpdate(rows) { this.screenRows = rows; this.onScreenRows?.(rows) } }

// Used only by test-main.cjs. It makes no network requests.
async function createBackend({ familyId, onChange, profile }) {
  const store = openParentStore(path.join(profile, familyId + '.sqlite'))
  const screen = openScreenStore(path.join(profile, familyId + '.screen.sqlite'))
  const client = {
    async signIn(email, password) {
      if (email !== 'parent@example.test' || password !== 'OnlyForTests2027!') throw Error('rejected')
    },
    async close() {},
    async bindDevice(input) { fixture.bindings.push(input) },
    async revokeDevice(id) { fixture.revoked.push(id) },
    async listScreenTime() {
      if (fixture.screenFailure) throw Error('screen unavailable')
      return fixture.screenRows
    },
    watchScreenTime({ onRows }) { fixture.onScreenRows = onRows; return () => { fixture.onScreenRows = null } }
  }
  const sync = {
    async reconcile() { onChange() },
    start() { return () => {} },
    async flush() {
      if (fixture.offline) throw Error('offline')
      for (const item of store.pending()) store.ack(item.id)
      onChange()
    }
  }
  fixture.backend = { client, store, sync, screen, onChange }
  app.adminFixture = fixture
  return fixture.backend
}
module.exports = { createBackend }
