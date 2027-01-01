const { DatabaseSync } = require('node:sqlite')

const ACTIONS = new Set(['deckNamesAndIds', 'getDeckStats', 'findCards', 'getReviewsOfCards'])
const id = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value)
const cardId = value => Number.isSafeInteger(value) && value > 0
const count = value => Number.isSafeInteger(value) && value >= 0

function studyDay(now, dayStartHour) {
  // This integration intentionally uses Moscow's fixed UTC+3 clock.
  const shifted = new Date(now.getTime() + (3 - dayStartHour) * 3600000)
  const day = shifted.toISOString().slice(0, 10)
  const start = Date.parse(day + 'T00:00:00.000Z') + (dayStartHour - 3) * 3600000
  return { day, start, end: start + 86400000 }
}

function openAnki({ database, childId, deckName, dayStartHour, endpoint = 'http://127.0.0.1:8765', fetchImpl = globalThis.fetch, now = () => new Date(), apiKey, staleAfterMs = 900000 }) {
  if (!id(childId) || typeof deckName !== 'string' || !deckName.trim() || deckName.length > 200 || /["\\*\r\n]/.test(deckName) ||
      !Number.isInteger(dayStartHour) || dayStartHour < 0 || dayStartHour > 23 || !Number.isSafeInteger(staleAfterMs) || staleAfterMs < 1 ||
      (apiKey !== undefined && (typeof apiKey !== 'string' || !apiKey || apiKey.length > 512))) throw Error('Invalid local Anki binding')
  const url = new URL(endpoint)
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password || url.search || url.hash || url.pathname !== '/') throw Error('AnkiConnect must use IPv4 loopback')
  const db = new DatabaseSync(database)
  db.exec('PRAGMA busy_timeout = 5000; CREATE TABLE IF NOT EXISTS anki_days (child_id TEXT NOT NULL, deck_name TEXT NOT NULL, day TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(child_id,deck_name,day))')
  let running = null
  let failed = null
  const load = day => {
    const row = day ? db.prepare('SELECT body FROM anki_days WHERE child_id=? AND deck_name=? AND day=?').get(childId, deckName, day) :
      db.prepare('SELECT body FROM anki_days WHERE child_id=? AND deck_name=? ORDER BY day DESC LIMIT 1').get(childId, deckName)
    return row ? JSON.parse(row.body) : null
  }
  function empty(reason = 'not_observed') {
    return { childId, deckName, day: studyDay(now(), dayStartHour).day, status: 'unknown', assignedReviews: null, completedReviews: null, remainingReviews: null,
      scheduledDueReviews: null, reviewAnswersToday: null, relearningAnswersToday: null, baselineKnown: false, lastSuccessfulAt: null, observedAt: null, reason }
  }
  function latest() {
    const previous = load()
    if (!previous) return empty(failed || 'not_observed')
    const result = { ...previous.summary }
    if (failed || result.day !== studyDay(now(), dayStartHour).day) return { ...result, status: 'stale', reason: failed || 'day_changed' }
    if (now().getTime() - Date.parse(result.lastSuccessfulAt) > staleAfterMs) return { ...result, status: 'stale', reason: 'not_refreshed' }
    return result
  }
  async function request(action, params = {}) {
    if (!ACTIONS.has(action)) throw Error('Action not permitted')
    const response = await fetchImpl(url.href, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, version: 6, params, ...(apiKey ? { key: apiKey } : {}) }) })
    if (!response.ok) throw Error('Anki unavailable')
    const body = await response.json()
    if (!body || body.error !== null || !Object.hasOwn(body, 'result')) throw Error('Invalid Anki response')
    return body.result
  }
  async function cards(query) {
    const result = await request('findCards', { query })
    if (!Array.isArray(result) || result.length > 10000 || !result.every(cardId)) throw Error('Invalid cards')
    return [...new Set(result)]
  }
  async function read() {
    const time = now()
    const period = studyDay(time, dayStartHour)
    const stored = load(period.day)
    const previous = stored?.periodStart === period.start ? stored : null
    const decks = await request('deckNamesAndIds')
    if (!decks || !Object.hasOwn(decks, deckName) || !cardId(decks[deckName])) throw Error('Deck unavailable')
    // Verify existence before getDeckStats, whose older versions create unknown decks.
    const initialStats = await request('getDeckStats', { decks: [deckName] })
    const initialCount = initialStats?.[String(decks[deckName])]?.review_count
    if (!count(initialCount)) throw Error('Invalid deck counts')
    const base = 'deck:"' + deckName + '" '
    const due = await cards(base + 'is:review prop:due<=0 -is:buried -is:suspended')
    const relearning = await cards(base + 'is:review is:learn prop:due<=0 -is:buried -is:suspended')
    const rated = await cards(base + 'rated:1')
    const candidates = [...new Set([...(previous?.candidates || []), ...due])]
    const queryIds = [...new Set([...candidates, ...rated])]
    if (queryIds.length > 10000) throw Error('Too many cards')
    const reviewed = new Set()
    let reviewAnswersToday = 0
    let relearningAnswersToday = 0
    for (let offset = 0; offset < queryIds.length; offset += 250) {
      const batch = queryIds.slice(offset, offset + 250)
      const history = await request('getReviewsOfCards', { cards: batch })
      if (!history || typeof history !== 'object' || Array.isArray(history)) throw Error('Invalid history')
      for (const card of batch) {
        const rows = history[String(card)]
        if (!Array.isArray(rows) || rows.length > 100000) throw Error('Missing card history')
        const seen = new Set()
        for (const row of rows) {
          if (!row || !cardId(row.id) || !Number.isInteger(row.type) || !Number.isInteger(row.ease)) throw Error('Invalid review')
          if (seen.has(row.id)) continue
          seen.add(row.id)
          if (row.id < period.start || row.id >= period.end || row.id > time.getTime() || row.ease < 1 || row.ease > 4) continue
          if (row.type === 1) reviewAnswersToday++
          if (row.type === 2) relearningAnswersToday++
          if (row.type === 1 || row.type === 2) reviewed.add(card)
        }
      }
    }
    // Read the due-tree count after history. A concurrent answer can delay a
    // completion observation, but must not inflate the assigned daily target.
    const stats = await request('getDeckStats', { decks: [deckName] })
    const stat = stats?.[String(decks[deckName])]
    if (!stat || !count(stat.review_count)) throw Error('Invalid deck counts')
    if (!previous && initialCount !== stat.review_count) throw Error('Schedule changed while capturing baseline')
    // A snapshot taken after studying cannot prove which cards were assigned.
    const baselineKnown = previous?.summary.baselineKnown ?? reviewed.size === 0
    const outstanding = new Set([...due, ...relearning])
    const completed = candidates.filter(card => reviewed.has(card) && !outstanding.has(card)).length
    const assigned = baselineKnown ? Math.max(previous?.summary.assignedReviews || 0, completed + stat.review_count + relearning.length) : null
    const completedReviews = baselineKnown ? Math.min(completed, assigned) : null
    const remainingReviews = baselineKnown ? Math.max(0, assigned - completedReviews) : null
    const status = !baselineKnown ? 'unknown' : assigned === 0 ? 'no_assignments' : remainingReviews === 0 ? 'done' : 'pending'
    const summary = { childId, deckName, day: period.day, status, assignedReviews: assigned, completedReviews, remainingReviews,
      scheduledDueReviews: stat.review_count, reviewAnswersToday, relearningAnswersToday, baselineKnown,
      lastSuccessfulAt: time.toISOString(), observedAt: time.toISOString(), reason: baselineKnown ? null : 'baseline_missing' }
    db.prepare('INSERT INTO anki_days VALUES (?,?,?,?) ON CONFLICT(child_id,deck_name,day) DO UPDATE SET body=excluded.body')
      .run(childId, deckName, period.day, JSON.stringify({ periodStart: period.start, candidates, summary }))
    failed = null
    return summary
  }
  async function poll() {
    if (running) return running
    running = read().catch(error => { failed = error.message === 'Deck unavailable' ? 'deck_missing' : 'unavailable'; return latest() }).finally(() => { running = null })
    return running
  }
  return { poll, latest, close() { db.close() } }
}

module.exports = { openAnki, studyDay }
