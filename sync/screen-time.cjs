const { identifier } = require('../service/model.cjs')

function screenTime(raw) {
  const fields = ['childId', 'deviceId', 'profileId', 'day', 'ms', 'polledAt']
  if (!raw || Object.getPrototypeOf(raw) !== Object.prototype || Object.keys(raw).length !== fields.length || !fields.every(key => Object.hasOwn(raw, key))) {
    throw new TypeError('Invalid screen time fields')
  }
  const { childId, deviceId, profileId, day, ms, polledAt } = raw
  for (const value of [childId, deviceId, profileId]) identifier(value)
  if (typeof day !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(day) || !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0, 10) !== day) throw new TypeError('Invalid day')
  if (ms !== null && (!Number.isSafeInteger(ms) || ms < 0)) throw new TypeError('Invalid duration')
  if (typeof polledAt !== 'string' || !Number.isFinite(Date.parse(polledAt)) || new Date(polledAt).toISOString() !== polledAt) throw new TypeError('Invalid poll date')
  return Object.freeze({ childId, deviceId, profileId, day, ms, polledAt })
}
function screenTimeId(raw) {
  const value = screenTime(raw)
  return `${value.deviceId}~${value.profileId}~${value.day}`
}
async function publishStoredScreenTime({ client, store, childId, deviceId }) {
  identifier(childId)
  identifier(deviceId)
  let published = 0, unchanged = 0
  // SQLite remains the durable source. A failed transfer can be retried in full.
  for (const row of store.listScreenTime()) {
    const value = screenTime({ childId, deviceId, profileId: row.profileId, day: row.day, ms: row.ms, polledAt: row.polledAt })
    if (await client.publishScreenTime(value)) published++
    else unchanged++
  }
  return { published, unchanged }
}
module.exports = { screenTime, screenTimeId, publishStoredScreenTime }
