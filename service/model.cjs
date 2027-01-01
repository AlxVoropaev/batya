'use strict'

// Documents cross a trust boundary. A chat, photo or key must never be smuggled
// into a write via an extra property. Reject instead of silently dropping data.
function check(condition, field) {
  if (!condition) throw new TypeError('Invalid ' + field)
}

function fields(value, names) {
  check(value && Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).length === names.length && names.every(key => Object.hasOwn(value, key)), 'fields')
}

function identifier(value) {
  check(typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value), 'id')
  return value
}

function revision(value) {
  check(Number.isSafeInteger(value) && value > 0, 'version')
}

function assignment(raw) {
  const reading = raw?.kind === 'reading'
  fields(raw, ['id', 'childId', 'source', 'version', 'title', 'text', 'dueAt', 'cancelled',
    ...(reading ? ['kind', 'questions'] : [])])
  const { id, childId, source, version, title, text, dueAt, cancelled } = raw
  identifier(id)
  identifier(childId)
  revision(version)
  check(source === 'parent' || source === 'mojo', 'source')
  check(typeof title === 'string' && title.trim() && title.length <= 160, 'title')
  check(typeof text === 'string' && text.trim() && text.length <= 8000, 'text')
  check(typeof cancelled === 'boolean', 'cancelled')
  check(dueAt === null || (typeof dueAt === 'string' &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(dueAt) &&
    Number.isFinite(Date.parse(dueAt)) &&
    new Date(dueAt).toISOString() === dueAt.replace(/(\d\d:\d\d:\d\d)Z$/, '$1.000Z')), 'dueAt')
  const value = { id, childId, source, version, title, text, dueAt, cancelled }
  if (reading) {
    const q = raw.questions
    check(Array.isArray(q) && q.length === 2 &&
      [q[0], q[1]].every(s => typeof s === 'string' && s.trim() && s.length <= 500) &&
      q[0].trim().toLowerCase() !== q[1].trim().toLowerCase(), 'questions')
    value.kind = 'reading'
    value.questions = Object.freeze([...q])
  }
  return Object.freeze(value)
}

function progress(raw) {
  fields(raw, ['assignmentId', 'childId', 'deviceId', 'version', 'attemptNo', 'outcome'])
  const { assignmentId, childId, deviceId, version, attemptNo, outcome } = raw
  for (const id of [assignmentId, childId, deviceId]) identifier(id)
  revision(version)
  check(Number.isSafeInteger(attemptNo) && attemptNo >= 0, 'attemptNo')
  check(attemptNo === 0 ? outcome === 'received' : ['retry', 'passed'].includes(outcome), 'outcome')
  return Object.freeze({ assignmentId, childId, deviceId, version, attemptNo, outcome })
}

function progressId(raw) {
  const p = progress(raw)
  return [p.assignmentId, p.version, p.attemptNo, p.deviceId].join('~')
}

// A late listener can deliver any revision first, including a cancellation.
function transition(previous, incoming) {
  const next = assignment(incoming)
  if (previous == null) return 'apply'
  const prev = assignment(previous)
  check(prev.id === next.id && prev.childId === next.childId && prev.source === next.source, 'identity')
  if (prev.version === next.version) {
    // Both documents have a canonical field order after validation.
    check(JSON.stringify(prev) === JSON.stringify(next), 'version conflict')
  }
  return next.version > prev.version ? 'apply' : 'ignore'
}

function delivery(task, report, sent) {
  if (!sent) return 'В очереди'
  if (!report || report.assignmentId !== task.id || report.childId !== task.childId ||
      report.version !== task.version) return 'Отправлено'
  return !task.cancelled && progress(report).attemptNo > 0 ? 'Проверено' : 'Получено'
}

module.exports = { identifier, assignment, progress, progressId, transition, delivery }
