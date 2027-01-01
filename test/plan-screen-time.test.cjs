'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { openStore } = require('../service/store.cjs')
const { pollScreenTime, buildSummary } = require('../integrations/family-safety/reader.cjs')

const profiles = [{ profileId: 'study', entityId: 'sensor.test_study' }, { profileId: 'games', entityId: 'sensor.test_games' }]
const now = '2001-02-07T21:10:00.000Z' // February 8 in Moscow.
const polledAt = '2001-02-08T00:05:00+03:00'
const days = ['2001-02-02', '2001-02-03', '2001-02-04', '2001-02-05', '2001-02-06', '2001-02-07', '2001-02-08']
function fixture(t) {
  const store = openStore(':memory:', { deviceId: 'demo-device', childId: 'demo-child' })
  t.after(() => store.close())
  return store
}
function sensor(entityId, ms = 60000, overrides = {}) {
  return { entity_id: entityId, state: '1', attributes: {
    profile_label: 'Fictional personal name', devices_by_profile: [{ name: 'SAME-DEVICE', ms }],
    last_api_poll: polledAt, usage_by_day_ms: Object.fromEntries(days.map(day => [day, ms])), ...overrides
  } }
}
function response(url, value, extra = {}) {
  return { url, redirected: false, ok: true, status: 200, json: async () => value, ...extra }
}
function options(store, fetchImpl, extras = {}) {
  return { store, fetchImpl, profiles, now, baseUrl: 'https://ha.example.test:8123', token: 'test-secret', ...extras }
}

test('only explicitly bound sensor GETs are fetched, dates use Moscow and devices are not summed twice', async t => {
  const store = fixture(t), calls = []
  const result = await pollScreenTime(options(store, async (url, init) => {
    calls.push(url)
    assert.equal(init.method, 'GET')
    assert.equal(init.redirect, 'error')
    assert.equal(init.credentials, 'omit')
    assert.equal(init.headers.Authorization, 'Bearer test-secret')
    const entityId = new URL(url).pathname.split('/').at(-1)
    return response(url, sensor(entityId, entityId.endsWith('study') ? 60000 : 0))
  }))
  assert.equal(calls.length, 2)
  assert.deepEqual(result.profiles.map(row => row.status), ['ok', 'ok'])
  assert.equal(store.listScreenTime().length, 14)
  assert.equal(store.listScreenTime()[0].polledAt, '2001-02-07T21:05:00.000Z')
  const summary = buildSummary({ store, profiles, now })
  assert.equal(summary.today.day, '2001-02-08')
  assert.equal(summary.today.ms, 60000)
  assert.equal(summary.week.ms, 7 * 60000)
  assert.equal(summary.today.provisional, true)
  assert.equal(summary.week.complete, true)
  assert.doesNotMatch(JSON.stringify({ result, summary }), /test-secret|Fictional|SAME-DEVICE|sensor\.test/)
})

test('repeated or older reports never overwrite the latest totals and unknown data preserves the last good value', async t => {
  const store = fixture(t)
  const poll = attributes => pollScreenTime(options(store, async url => response(url, sensor(new URL(url).pathname.split('/').at(-1), 60000, attributes))))
  await poll({})
  assert.equal((await poll({})).profiles[0].stored, 0)
  await poll({ last_api_poll: '2001-02-07T20:00:00Z', usage_by_day_ms: Object.fromEntries(days.map(day => [day, 999])) })
  assert.equal(buildSummary({ store, profiles, now }).week.ms, 14 * 60000)
  await poll({ last_api_poll: '2001-02-07T21:06:00Z', usage_by_day_ms: {} })
  assert.equal(buildSummary({ store, profiles, now }).today.ms, 120000)
})

test('zero, missing and stale values stay distinct and summaries do not mutate SQLite', async t => {
  const store = fixture(t)
  const attrs = { usage_by_day_ms: { '2001-02-08': 0 }, last_api_poll: '2001-02-07T18:00:00Z' }
  const result = await pollScreenTime(options(store, async url => response(url, sensor(new URL(url).pathname.split('/').at(-1), 0, attrs))))
  assert.equal(result.profiles[0].status, 'stale')
  const before = store.listScreenTime()
  const summary = buildSummary({ store, profiles, now })
  assert.equal(summary.today.ms, 0)
  assert.equal(summary.today.stale, true)
  assert.equal(summary.week.ms, null)
  assert.equal(summary.week.complete, false)
  assert.equal(summary.days[0].ms, null)
  assert.deepEqual(store.listScreenTime(), before)
})

test('invalid URLs and unbound entities are rejected before any transport call', async t => {
  const store = fixture(t)
  let calls = 0
  const fetchImpl = async () => { calls++; throw Error() }
  for (const baseUrl of ['http://ha.test', 'https://user:password@ha.test', 'https://ha.test/task?url=evil', 'https://ha.test/#fragment']) {
    await assert.rejects(pollScreenTime(options(store, fetchImpl, { baseUrl })))
  }
  for (const bound of [[], [profiles[0], profiles[0]], [{ profileId: 'study', entityId: 'https://evil.test' }], [{ profileId: 'study', entityId: 'sensor.test/../../api/services' }], [{ ...profiles[0], url: 'https://evil.test' }], [{ profileId: undefined, entityId: 'sensor.test' }]]) {
    await assert.rejects(pollScreenTime(options(store, fetchImpl, { profiles: bound })))
  }
  assert.equal(calls, 0)
})

test('redirect responses, wrong sensors and transport errors expose no token or raw diagnostics', async t => {
  const store = fixture(t)
  for (const fetchImpl of [
    async url => response(url, {}, { redirected: true, url: 'https://evil.test' }),
    async url => response(url, sensor('sensor.not_bound')),
    async () => { throw Error('test-secret https://evil.test private body') },
    async url => response(url, {}, { ok: false, status: 302 })
  ]) {
    const result = await pollScreenTime(options(store, fetchImpl))
    assert.deepEqual(result.profiles.map(row => row.status), ['error', 'error'])
    assert.doesNotMatch(JSON.stringify(result), /secret|evil|private/)
  }
  assert.deepEqual(store.listScreenTime(), [])
})

test('Microsoft sign-in and Home Assistant access errors have separate notices and preserve old readings', async t => {
  const store = fixture(t)
  store.saveScreenTime({ profileId: 'study', day: days.at(-1), ms: 60000, polledAt: '2001-02-07T20:00:00.000Z' })
  const before = store.listScreenTime()
  const microsoft = await pollScreenTime(options(store, async url => response(url, sensor(new URL(url).pathname.split('/').at(-1), 0, { auth_status: 'signin_required' }))))
  assert.equal(microsoft.needsReauth, true)
  assert.equal(microsoft.needsAccess, false)
  const access = await pollScreenTime(options(store, async url => response(url, {}, { ok: false, status: 401 })))
  assert.equal(access.needsAccess, true)
  assert.equal(access.needsReauth, false)
  assert.deepEqual(store.listScreenTime(), before)
})

test('invalid durations and missing timestamps cannot create partial writes', async t => {
  const store = fixture(t)
  for (const overrides of [
    { usage_by_day_ms: { [days[0]]: 1, [days[1]]: -1 } },
    { usage_by_day_ms: { [days[0]]: '0' } },
    { usage_by_day_ms: { [days[0]]: Number.MAX_SAFE_INTEGER + 1 } },
    { last_api_poll: 'missing' }, { last_api_poll: '2001-03-01T10:00:00Z' }
  ]) {
    const result = await pollScreenTime(options(store, async url => response(url, sensor(new URL(url).pathname.split('/').at(-1), 0, overrides))))
    assert.equal(result.profiles[0].status, 'error')
  }
  assert.deepEqual(store.listScreenTime(), [])
})
