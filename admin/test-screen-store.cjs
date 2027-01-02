const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { openScreenStore } = require('./screen-store.cjs')

const now = '2001-02-07T12:00:00.000Z'
const sync = '2001-02-07T12:01:00.000Z'
const older = '2001-02-07T10:00:00.000Z'
function value(profileId, day, ms, polledAt = now, deviceId = 'laptop') {
  return { childId: 'child', deviceId, profileId, day, ms, polledAt }
}
function rows() {
  return Array.from({ length: 7 }, (_, i) => value('study', '2001-02-0' + (i + 1), i === 6 ? 0 : 60000))
}

test('screen cache distinguishes zero, missing, stale and source/sync times', () => {
  const store = openScreenStore(':memory:')
  try {
    assert.equal(store.summary('child', { now }).lastSyncedAt, null)
    store.applyRows('child', [...rows(), value('games', '2001-02-07', 120000, older)], sync)
    const result = store.summary('child', { now })
    assert.equal(result.profiles[0].today.ms, 0)
    assert.equal(result.profiles[0].week.ms, 360000)
    assert.equal(result.profiles[0].today.stale, false)
    assert.equal(result.profiles[1].today.ms, 120000)
    assert.equal(result.profiles[1].today.stale, true)
    assert.equal(result.profiles[1].week.ms, null)
    assert.equal(result.profiles[1].days[0].ms, null)
    assert.equal(result.today.ms, 120000)
    assert.equal(result.week.ms, null)
    assert.equal(result.lastSourcePoll, now)
    assert.equal(result.lastSyncedAt, sync)
  } finally { store.close() }
})

test('missing or older reports preserve successful values without refreshing source age', () => {
  const store = openScreenStore(':memory:')
  try {
    store.applyRows('child', [value('study', '2001-02-07', 60000, older)], sync)
    store.applyRows('child', [value('study', '2001-02-07', null)], '2001-02-07T12:02:00.000Z')
    store.applyRows('child', [value('study', '2001-02-07', 999, '2001-02-07T09:00:00.000Z')], '2001-02-07T12:03:00.000Z')
    const summary = store.summary('child', { now })
    assert.equal(summary.profiles[0].today.ms, 60000)
    assert.equal(summary.profiles[0].today.polledAt, older)
    assert.equal(summary.profiles[0].today.stale, true)
    assert.equal(summary.lastSyncedAt, '2001-02-07T12:03:00.000Z')
  } finally { store.close() }
})

test('invalid batches are atomic and cannot read another child', () => {
  const store = openScreenStore(':memory:')
  try {
    assert.throws(() => store.applyRows('child', [value('study', '2001-02-07', 0), value('games', '2001-02-31', 0)], sync))
    assert.equal(store.summary('child', { now }).lastSyncedAt, null)
    assert.throws(() => store.applyRows('child', [{ ...value('study', '2001-02-07', 0), childId: 'other' }], sync))
    assert.throws(() => store.applyRows('child', [{ ...value('study', '2001-02-07', 0), password: 'fiction' }], sync))
    assert.throws(() => store.applyRows('child', [value('study', '2001-02-07', -1)], sync))
    store.applyRows('child', rows(), sync)
    assert.equal(store.summary('other', { now }).profiles[0].today.ms, null)
  } finally { store.close() }
})

test('a replacement device updates one profile instead of adding it twice', () => {
  const store = openScreenStore(':memory:')
  try {
    store.applyRows('child', [value('study', '2001-02-07', 60000, older), value('study', '2001-02-07', 120000, now, 'new-laptop')], sync)
    assert.equal(store.summary('child', { now, profiles: ['study'] }).today.ms, 120000)
  } finally { store.close() }
})

test('screen values and successful sync time survive reopening the cache', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'klodik-screen-cache-'))
  const filename = path.join(dir, 'screen.sqlite')
  let store
  try {
    store = openScreenStore(filename)
    store.applyRows('child', rows(), sync)
    store.close()
    store = openScreenStore(filename)
    assert.equal(store.summary('child', { now }).profiles[0].today.ms, 0)
    assert.equal(store.summary('child', { now }).lastSyncedAt, sync)
  } finally { store?.close(); fs.rmSync(dir, { recursive: true, force: true }) }
})
