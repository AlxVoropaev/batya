const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { openAnki, studyDay } = require('../integrations/anki/adapter.cjs')

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'klodik-anki-'))
  const state = { time: new Date('2027-01-01T10:00:00.000Z'), due: [101, 102], relearning: [], rated: [], history: {}, dueCount: 2, fail: false, decks: { English: 1 } }
  const calls = []
  const fetchImpl = async (url, options) => {
    assert.equal(url, 'http://127.0.0.1:8765/')
    assert.equal(options.redirect, 'error')
    const body = JSON.parse(options.body)
    calls.push(body)
    if (state.fail) throw Error('private underlying failure')
    let result
    if (body.action === 'deckNamesAndIds') result = state.decks
    else if (body.action === 'getDeckStats') result = { 1: { review_count: state.dueCount, new_count: 70, learn_count: 80 } }
    else if (body.action === 'findCards') {
      assert.match(body.params.query, /^deck:"English" /)
      result = body.params.query.includes('rated:1') ? state.rated : body.params.query.includes('is:learn') ? state.relearning : state.due
    } else if (body.action === 'getReviewsOfCards') {
      result = Object.fromEntries(body.params.cards.map(id => [id, state.history[id] || []]))
    } else throw Error('Unexpected or modifying action ' + body.action)
    return { ok: true, json: async () => ({ result, error: null }) }
  }
  const options = { database: path.join(directory, 'anki.sqlite'), childId: 'demo-child', deckName: 'English', dayStartHour: 4, fetchImpl, now: () => state.time }
  const opened = new Set()
  const open = (changes = {}) => { const adapter = openAnki({ ...options, ...changes }); opened.add(adapter); return adapter }
  const close = adapter => {
    adapter.close()
    opened.delete(adapter)
  }
  t.after(() => {
    // Windows keeps the database file locked until every connection is closed.
    for (const adapter of opened) close(adapter)
    fs.rmSync(directory, { force: true, recursive: true })
  })
  const review = (type = 1, ease = 3, offset = 1000) => ({ id: state.time.getTime() - offset, type, ease })
  return { state, calls, open, close, options, review }
}

test('scheduled reviews complete once, while first-time learning is excluded', async t => {
  const f = fixture(t)
  const adapter = f.open()
  let summary = await adapter.poll()
  assert.equal(summary.status, 'pending')
  assert.equal(summary.assignedReviews, 2)
  assert.equal(summary.completedReviews, 0)
  f.state.due = [102]
  f.state.dueCount = 1
  f.state.rated = [101, 999]
  f.state.history = { 101: [f.review()], 999: [f.review(0)] }
  summary = await adapter.poll()
  assert.equal(summary.completedReviews, 1)
  assert.equal(summary.remainingReviews, 1)
  assert.equal(summary.reviewAnswersToday, 1)
  assert.equal(summary.relearningAnswersToday, 0)
  f.state.due = []
  f.state.dueCount = 0
  f.state.rated = [101, 102, 999]
  f.state.history[102] = [f.review()]
  summary = await adapter.poll()
  assert.equal(summary.status, 'done')
  assert.equal(summary.completedReviews, 2)
  assert.deepEqual(await adapter.poll(), summary)
  assert.ok(f.calls.every(call => ['deckNamesAndIds', 'getDeckStats', 'findCards', 'getReviewsOfCards'].includes(call.action)))
  assert.ok(f.calls.filter(call => call.action === 'findCards' && !call.params.query.includes('rated:1')).every(call => call.params.query.includes('is:review')))
})

test('Anki daily review cap does not turn the entire overdue backlog into today\'s assignment', async t => {
  const f = fixture(t)
  const adapter = f.open()
  f.state.due = [101, 102, 103, 104]
  f.state.dueCount = 1
  assert.equal((await adapter.poll()).assignedReviews, 1)
  f.state.due = [102, 103, 104]
  f.state.dueCount = 0
  f.state.rated = [101]
  f.state.history[101] = [f.review()]
  const summary = await adapter.poll()
  assert.equal(summary.status, 'done')
  assert.equal(summary.assignedReviews, 1)
})

test('wrong answer remains pending through relearning and repeated answers do not duplicate completed cards', async t => {
  const f = fixture(t)
  const adapter = f.open()
  f.state.due = [101]
  f.state.dueCount = 1
  await adapter.poll()
  f.state.dueCount = 0
  f.state.relearning = [101]
  f.state.rated = [101]
  f.state.history[101] = [f.review(1, 1, 2000), f.review(2, 2, 1000)]
  let summary = await adapter.poll()
  assert.equal(summary.status, 'pending')
  assert.equal(summary.completedReviews, 0)
  assert.equal(summary.reviewAnswersToday, 1)
  assert.equal(summary.relearningAnswersToday, 1)
  f.state.due = []
  f.state.relearning = []
  f.state.history[101].push(f.review(2, 3, 500))
  summary = await adapter.poll()
  assert.equal(summary.status, 'done')
  assert.equal(summary.completedReviews, 1)
  assert.equal(summary.relearningAnswersToday, 2)
})

test('late first observation is unknown even if due queue is empty and review answers exist', async t => {
  const f = fixture(t)
  f.state.due = []
  f.state.dueCount = 0
  f.state.rated = [101]
  f.state.history[101] = [f.review()]
  let adapter = f.open()
  const summary = await adapter.poll()
  assert.equal(summary.status, 'unknown')
  assert.equal(summary.reason, 'baseline_missing')
  assert.equal(summary.reviewAnswersToday, 1)
  assert.equal(summary.completedReviews, null)
  f.close(adapter)
  adapter = f.open()
  assert.equal((await adapter.poll()).status, 'unknown')
})

test('an observed empty review schedule is distinguished from done and counts no new cards', async t => {
  const f = fixture(t)
  f.state.due = []
  f.state.dueCount = 0
  f.state.rated = [999]
  f.state.history[999] = [f.review(0), f.review(3), f.review(4, 0)]
  const summary = await f.open().poll()
  assert.equal(summary.status, 'no_assignments')
  assert.equal(summary.assignedReviews, 0)
  assert.equal(summary.reviewAnswersToday, 0)
})

test('missing deck is unknown and never calls actions that might create a deck', async t => {
  const f = fixture(t)
  f.state.decks = { Other: 2 }
  const summary = await f.open().poll()
  assert.equal(summary.status, 'unknown')
  assert.equal(summary.reason, 'deck_missing')
  assert.deepEqual(f.calls.map(call => call.action), ['deckNamesAndIds'])
})

test('local snapshot survives restart and network errors preserve its successful date', async t => {
  const f = fixture(t)
  let adapter = f.open()
  const summary = await adapter.poll()
  f.close(adapter)
  adapter = f.open()
  assert.deepEqual(adapter.latest(), summary)
  f.state.time = new Date('2027-01-01T11:00:00.000Z')
  f.state.fail = true
  const stale = await adapter.poll()
  assert.equal(stale.status, 'stale')
  assert.equal(stale.assignedReviews, 2)
  assert.equal(stale.lastSuccessfulAt, summary.lastSuccessfulAt)
  assert.ok(!JSON.stringify(stale).includes('private underlying'))
  f.state.time = new Date('2027-01-02T11:00:00.000Z')
  f.close(adapter)
  adapter = f.open()
  assert.equal(adapter.latest().reason, 'day_changed')
  assert.equal((await adapter.poll()).day, '2027-01-01')
})

test('daily snapshot uses explicit Moscow Anki rollover and ignores previous-day and future answers', async t => {
  const f = fixture(t)
  assert.equal(studyDay(new Date('2027-01-02T00:59:59.000Z'), 4).day, '2027-01-01')
  assert.equal(studyDay(new Date('2027-01-02T01:00:00.000Z'), 4).day, '2027-01-02')
  f.state.rated = [999]
  f.state.history[999] = [{ ...f.review(), id: Date.parse('2026-12-31T12:00:00.000Z') }, { ...f.review(), id: f.state.time.getTime() + 1000 }]
  const adapter = f.open()
  assert.equal((await adapter.poll()).status, 'pending')
  f.state.time = new Date('2027-01-03T11:00:00.000Z')
  f.state.history = {}
  f.state.rated = []
  const summary = await adapter.poll()
  assert.equal(summary.day, '2027-01-03')
  assert.equal(summary.completedReviews, 0)
})

test('only loopback and an exact deck name are accepted', t => {
  const f = fixture(t)
  for (const endpoint of ['http://192.168.1.2:8765', 'https://127.0.0.1:8765', 'http://example.test', 'http://user:password@127.0.0.1:8765']) {
    assert.throws(() => f.open({ endpoint }))
  }
  assert.throws(() => f.open({ deckName: 'English" or deck:*' }))
  assert.throws(() => f.open({ dayStartHour: undefined }))
})

test('old same-day observations are marked stale and another binding cannot read them', async t => {
  const f = fixture(t)
  const adapter = f.open()
  await adapter.poll()
  f.state.time = new Date('2027-01-01T10:16:00.000Z')
  assert.equal(adapter.latest().status, 'stale')
  assert.equal(adapter.latest().reason, 'not_refreshed')
  assert.equal(f.open({ childId: 'other-child' }).latest().status, 'unknown')
})

test('an unstable initial due count is not accepted as a zero assignment', async t => {
  const f = fixture(t)
  let readings = 0
  const original = f.options.fetchImpl
  const fetchImpl = async (url, options) => {
    const body = JSON.parse(options.body)
    if (body.action === 'getDeckStats' && ++readings === 2) f.state.dueCount = 0
    return original(url, options)
  }
  const summary = await f.open({ fetchImpl }).poll()
  assert.equal(summary.status, 'unknown')
  assert.equal(summary.assignedReviews, null)
})
