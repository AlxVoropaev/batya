'use strict'

const DAY = 86400000
const ID = /^[A-Za-z0-9_-]{1,64}$/
const ENTITY = /^sensor\.[a-z0-9_]{1,128}$/
const DEFAULT_STALE_MS = 30 * 60000
const REAUTH = new Set(['reauth_required', 'signin_required', 'authentication_required'])

function clock(now = new Date(), staleAfterMs = DEFAULT_STALE_MS) {
  const date = new Date(now)
  if (!Number.isFinite(date.getTime()) || !Number.isSafeInteger(staleAfterMs) || staleAfterMs < 1) throw Error('Invalid clock')
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date)
  const days = Array.from({ length: 7 }, (_, i) => new Date(Date.parse(today + 'T00:00:00.000Z') - (6 - i) * DAY).toISOString().slice(0, 10))
  return { now: date.getTime(), today, days, staleAfterMs }
}

function bindings(profiles) {
  if (!Array.isArray(profiles) || !profiles.length || profiles.length > 32) throw Error('Invalid profiles')
  const ids = new Set(), entities = new Set()
  for (const profile of profiles) {
    if (!profile || Object.getPrototypeOf(profile) !== Object.prototype || Object.keys(profile).length !== 2 ||
        typeof profile.profileId !== 'string' || typeof profile.entityId !== 'string' ||
        !ID.test(profile.profileId) || !ENTITY.test(profile.entityId) || ids.has(profile.profileId) || entities.has(profile.entityId)) throw Error('Invalid profiles')
    ids.add(profile.profileId)
    entities.add(profile.entityId)
  }
  return profiles
}

function origin(baseUrl) {
  const url = new URL(baseUrl)
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') throw Error('Invalid Home Assistant URL')
  return url.origin
}

function timestamp(raw, now) {
  if (typeof raw !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(raw)) return null
  const parsed = Date.parse(raw)
  const day = Date.parse(raw.slice(0, 10) + 'T00:00:00Z')
  if (!Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== raw.slice(0, 10)) return null
  if (!Number.isFinite(parsed) || parsed > now + 5 * 60000) return null
  return new Date(parsed).toISOString()
}

function sum(values) {
  if (values.some(value => value === null)) return null
  const total = values.reduce((a, b) => a + b, 0)
  return Number.isSafeInteger(total) ? total : null
}

async function pollScreenTime({ store, baseUrl, token, profiles, fetchImpl = fetch, now = new Date(), staleAfterMs = DEFAULT_STALE_MS }) {
  const root = origin(baseUrl)
  bindings(profiles)
  const time = clock(now, staleAfterMs)
  if (typeof token !== 'string' || !token || token.length > 8192 || /[\s\x00-\x1f\x7f]/.test(token) || typeof fetchImpl !== 'function') throw Error('Invalid Home Assistant credentials')
  const known = new Map(store.listScreenTime().map(row => [row.profileId + '/' + row.day, row]))
  const results = []
  for (const { profileId, entityId } of profiles) {
    const entry = { profileId, status: 'error', polledAt: null, stored: 0 }
    try {
      const url = root + '/api/states/' + entityId
      const response = await fetchImpl(url, {
        method: 'GET', redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(10000),
        headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' }
      })
      // The response URL check is additional protection for injected transports.
      if (response.redirected || (response.url && response.url !== url)) throw Error('Unexpected redirect')
      if (response.status === 401 || response.status === 403) {
        entry.status = 'access_required'
      } else if (response.status === 404) {
        entry.status = 'unavailable'
      } else if (response.ok && response.status === 200) {
        const length = response.headers?.get?.('content-length')
        if (length && Number(length) > 1024 * 1024) throw Error('Response too large')
        const sensor = await response.json()
        if (!sensor || sensor.entity_id !== entityId || !sensor.attributes || typeof sensor.attributes !== 'object') throw Error('Unexpected sensor')
        const attributes = sensor.attributes
        const reauth = attributes.reauth_required === true || [sensor.state, attributes.auth_status, attributes.connection_status].some(value => REAUTH.has(value))
        if (reauth) {
          entry.status = 'reauth_required'
        } else if (sensor.state === 'unavailable' || sensor.state === 'unknown') {
          entry.status = 'unavailable'
        } else {
          const polledAt = timestamp(attributes.last_api_poll, time.now)
          const usage = attributes.usage_by_day_ms
          if (!polledAt || !usage || Object.getPrototypeOf(usage) !== Object.prototype) throw Error('Missing report')
          const rows = time.days.map(day => ({ day, ms: Object.hasOwn(usage, day) ? usage[day] : null }))
          if (rows.some(row => row.ms !== null && (!Number.isSafeInteger(row.ms) || row.ms < 0))) throw Error('Invalid duration')
          entry.polledAt = polledAt
          const stale = time.now - Date.parse(polledAt) > time.staleAfterMs
          entry.status = stale ? 'stale' : rows.some(row => row.ms === null) ? 'incomplete' : 'ok'
          for (const { day, ms } of rows) {
            // A missing value does not erase the last successful reading.
            if (ms === null && known.get(profileId + '/' + day)?.ms != null) continue
            if (store.saveScreenTime({ profileId, day, ms, polledAt })) entry.stored++
          }
        }
      }
    } catch {
      // Network diagnostics can contain URLs, tokens and raw Microsoft responses.
      entry.status = 'error'
    }
    results.push(entry)
  }
  const needsReauth = results.some(row => row.status === 'reauth_required')
  const needsAccess = results.some(row => row.status === 'access_required')
  return {
    profiles: results, needsReauth, needsAccess,
    notice: needsReauth ? 'Нужен вход взрослого в Home Assistant.' : needsAccess ? 'Проверь доступ службы к Home Assistant.' : null
  }
}

function buildSummary({ store, profiles, now = new Date(), staleAfterMs = DEFAULT_STALE_MS }) {
  const time = clock(now, staleAfterMs)
  const saved = store.listScreenTime()
  const profileIds = profiles === undefined ? [...new Set(saved.map(row => row.profileId))] : bindings(profiles).map(row => row.profileId)
  if (profileIds.some(id => !ID.test(id))) throw Error('Invalid stored profile')
  const rows = new Map(saved.filter(row => profileIds.includes(row.profileId)).map(row => [row.profileId + '/' + row.day, row]))
  const profileSummaries = profileIds.map(profileId => {
    const days = time.days.map(day => {
      const row = rows.get(profileId + '/' + day)
      const polledAt = timestamp(row?.polledAt, time.now)
      const ms = Number.isSafeInteger(row?.ms) && row.ms >= 0 ? row.ms : null
      return { day, ms, polledAt, provisional: day === time.today, stale: !polledAt || time.now - Date.parse(polledAt) > time.staleAfterMs }
    })
    const ms = sum(days.map(row => row.ms))
    return { profileId, days, today: days.at(-1), week: { ms, complete: ms !== null, provisional: true, stale: days.some(row => row.stale) } }
  })
  const days = time.days.map((day, i) => {
    const selected = profileSummaries.map(profile => profile.days[i])
    const ms = selected.length ? sum(selected.map(row => row.ms)) : null
    return { day, ms, complete: ms !== null, provisional: day === time.today, stale: !selected.length || selected.some(row => row.stale) }
  })
  const ms = sum(days.map(row => row.ms))
  return { timezone: 'Europe/Moscow', profiles: profileSummaries, days, today: days.at(-1), week: { ms, complete: ms !== null, provisional: true, stale: days.some(row => row.stale) } }
}

module.exports = { pollScreenTime, buildSummary }

if (require.main === module) {
  const { openStore } = require('../../service/store.cjs')
  const store = openStore(':memory:', { deviceId: 'demo-device', childId: 'demo-child' })
  const profiles = [{ profileId: 'study', entityId: 'sensor.demo_study' }, { profileId: 'games', entityId: 'sensor.demo_games' }]
  const now = '2001-02-07T12:00:00.000Z'
  const fetchImpl = async url => ({
    status: 200, ok: true, url,
    json: async () => ({ entity_id: new URL(url).pathname.split('/').at(-1), state: '0', attributes: {
      last_api_poll: now,
      usage_by_day_ms: Object.fromEntries(Array.from({ length: 7 }, (_, i) => ['2001-02-0' + (i + 1), url.endsWith('study') ? i * 60000 : 0]))
    } })
  })
  pollScreenTime({ store, profiles, now, baseUrl: 'https://home-assistant.invalid', token: 'fiction', fetchImpl })
    .then(() => console.log(JSON.stringify(buildSummary({ store, profiles, now }), null, 2)))
    .catch(() => { console.error('Не удалось проверить вымышленную статистику.'); process.exitCode = 1 })
    .finally(() => store.close())
}
