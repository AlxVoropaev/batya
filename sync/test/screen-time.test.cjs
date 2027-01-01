const { test } = require('node:test')
const assert = require('node:assert/strict')
const { screenTime, screenTimeId, publishStoredScreenTime } = require('../screen-time.cjs')
const row = { childId: 'demo-child', deviceId: 'demo-laptop', profileId: 'study', day: '2001-02-01', ms: 0, polledAt: '2001-02-02T00:00:00.000Z' }

test('screen time keeps zero distinct from missing and rejects extra data or malformed dates', () => {
  assert.deepEqual(screenTime(row), row)
  assert.equal(screenTime({ ...row, ms: null }).ms, null)
  assert.equal(screenTimeId(row), 'demo-laptop~study~2001-02-01')
  for (const bad of [{ ...row, ms: -1 }, { ...row, ms: Infinity }, { ...row, day: '2001-02-30' }, { ...row, polledAt: '2001-02-02T00:00:00Z' }, { ...row, token: 'fiction' }, { ...row, profileId: '../study' }]) {
    assert.throws(() => screenTime(bad))
  }
})
test('SQLite rows are retried without losing source values after a partial transfer', async () => {
  const rows = [row, { ...row, profileId: 'play', ms: null }].map(({ childId, deviceId, ...value }) => value)
  let requests = 0
  const received = new Map()
  const client = {
    async publishScreenTime(value) {
      requests++
      if (requests === 2) throw new Error('Temporary outage')
      const key = screenTimeId(value)
      const changed = !received.has(key)
      received.set(key, value)
      return changed
    }
  }
  const store = { listScreenTime() { return rows } }
  const send = () => publishStoredScreenTime({ client, store, childId: 'demo-child', deviceId: 'demo-laptop' })
  await assert.rejects(send(), /Temporary outage/)
  assert.equal(rows[1].ms, null)
  assert.deepEqual(await send(), { published: 1, unchanged: 1 })
  assert.equal(received.size, 2)
  assert.equal(received.get('demo-laptop~study~2001-02-01').ms, 0)
  assert.equal(received.get('demo-laptop~play~2001-02-01').ms, null)
})
