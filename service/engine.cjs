'use strict'
const { identifier } = require('./model.cjs')
const { readingParts } = require('./reading.cjs')
const { isRecording, maxBytes } = require('../app/transcribe.cjs')

const moscowDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Moscow' })
const changed = 'Задание изменилось. Открой его заново в списке заданий.'
const interrupted = 'Ответ остановлен.'

// Only the host supplies identity. The renderer cannot record outcomes, select
// a device or read another session's pending request.
function createEngine({ store, childId, tutor, dictate, dailyLimit, afterAttempt = () => {} }) {
  identifier(childId)
  const active = new Map()
  const inFlight = new Set()
  function view(item) {
    return { ...item, progress: store.getProgress(item.id) }
  }
  function current(ref) {
    const item = store.getAssignment(ref.id)
    if (item && !item.cancelled && item.version === ref.version) return item
  }
  async function ask(sid, { requestId, data }, voice = false) {
    identifier(requestId)
    if (!tutor) return { error: 'Попроси взрослого настроить помощника. Задания доступны.' }
    if (active.has(sid)) return { error: 'Дождись предыдущего ответа.' }
    let audio
    if (voice) {
      if (!dictate) return { error: 'Голосовой ввод недоступен в этом режиме.' }
      if (typeof data !== 'string' || data.length > 4 * Math.ceil(maxBytes / 3)) throw Error('Invalid recording')
      audio = Buffer.from(data, 'base64')
      if (!isRecording(audio)) throw Error('Invalid recording')
    }
    const ref = !voice && data?.assignment
    const task = ref && current(ref)
    if (ref && !task) return { error: changed }
    if (ref) {
      identifier(ref.attemptId)
      const previous = store.getAttempt(ref.attemptId)
      if (previous) {
        if (previous.assignmentId !== task.id || previous.version !== task.version) throw Error('Attempt conflict')
        return { text: 'Эта попытка уже проверена. Результат сохранён.', progress: previous }
      }
      if (inFlight.has(ref.attemptId)) return { error: 'Попытка уже проверяется.' }
    }
    if (!voice && (!Array.isArray(data?.messages) || !data.messages.length || data.messages.length > 20 ||
        data.messages.at(-1)?.role !== 'user')) throw Error('Invalid messages')
    if (task?.kind === 'reading' && !readingParts(data.messages.at(-1).text)) {
      return { error: 'Перескажи текст своими словами и ответь на оба вопроса.' }
    }
    if (dailyLimit !== undefined && !store.reserveRequest(moscowDay.format(new Date()), dailyLimit)) {
      return { error: 'На сегодня закончились запросы к помощнику. Вернись к заданию завтра.' }
    }
    const controller = new AbortController()
    active.set(sid, { requestId, controller })
    if (ref) inFlight.add(ref.attemptId)
    try {
      const reply = voice ? await dictate(audio, controller.signal)
        : await tutor({ subject: data.subject, messages: data.messages }, task, controller.signal)
      if (controller.signal.aborted) return { error: interrupted }
      if (reply.error) return { error: reply.error }
      if (!task) return { text: reply.text }
      if (!current(ref)) return { error: changed }
      if (!['retry', 'passed'].includes(reply.outcome) || !reply.text?.trim()) {
        return { error: 'Не удалось проверить ответ. Попробуй ещё раз.' }
      }
      const progress = store.recordAttempt({
        assignmentId: task.id, version: task.version, outcome: reply.outcome, attemptId: ref.attemptId
      })
      // Delivery is independent of the tutor. A failed send stays in SQLite.
      Promise.resolve().then(afterAttempt).catch(() => {})
      return { text: reply.text, progress }
    } catch {
      return { error: controller.signal.aborted ? interrupted : 'Проверка не завершилась. Попробуй ещё раз.' }
    } finally {
      active.delete(sid)
      if (ref) inFlight.delete(ref.attemptId)
    }
  }
  return async function dispatch({ callerSid, childId: profile, operation, payload = {} }) {
    if (profile !== childId || !callerSid) throw Error('Forbidden')
    switch (operation) {
      case 'status': return tutor ? 'service' : 'unavailable-service'
      case 'plan.list': return store.listAssignments().map(view)
      case 'plan.get': {
        const item = store.getAssignment(payload.id)
        return item && !item.cancelled ? view(item) : null
      }
      case 'ask': return ask(callerSid, payload)
      case 'transcribe': return ask(callerSid, payload, true)
      case 'stop': {
        const pending = active.get(callerSid)
        if (pending && pending.requestId === payload.requestId) pending.controller.abort()
        return Boolean(pending?.controller.signal.aborted)
      }
      default: throw Error('Forbidden')
    }
  }
}
module.exports = { createEngine }
