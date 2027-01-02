const path = require('node:path')
const { openStore } = require('./store.cjs')
const { createEngine } = require('./engine.cjs')
const { readingParts } = require('./reading.cjs')

// Offline teaching fixture. The real worker never uses this checker.
const { exercise, reading } = require('./examples.mjs')
async function demoTutor({ messages }, task) {
  if (!task) return { text: 'Сейчас открыт учебный пример. Загляни в список заданий.' }
  const answer = messages.at(-1).text || ''
  if (task.kind === 'reading' && task.text === reading.text &&
      JSON.stringify(task.questions) === JSON.stringify(reading.questions)) {
    const parts = readingParts(answer)
    if (parts && parts[0].length > 20 && /мост/i.test(parts[1]) && /дожд/i.test(parts[2])) {
      return { text: 'Ты пересказал историю и ответил на оба вопроса. Готово!', outcome: 'passed' }
    }
    return { text: 'Перечитай, что ребята заметили у реки и почему изменили планы.', outcome: 'retry' }
  }
  if (task.kind || task.text !== exercise.text) {
    return { error: 'В деморежиме можно проверить только задания из примера.' }
  }
  const explained = /18\s*(?:[:/÷]|раздел|подел)\s*(?:ить\s+на\s+)?2|половин|поровну|две равн/i.test(answer)
  return /(?:^|[^\d])9(?!\d)/.test(answer) && explained
    ? { text: 'Верно! Обе половины пути равны. Хорошо, что ты объяснил решение.', outcome: 'passed' }
    : { text: 'Представь путь как две равные части. Как найти длину одной из них?', outcome: 'retry' }
}
function openDemo(dir, cloud) {
  const online = process.env.KLODIK_PLAN_SYNC === '1'
  const store = openStore(path.join(dir, cloud ? 'cloud.sqlite' : online ? 'emulator.sqlite' : 'plan.sqlite'), {
    deviceId: cloud?.deviceId ?? (online ? 'demo-laptop' : 'demo-device'), childId: cloud?.childId ?? exercise.childId
  })
  let sync
  if (online) {
    // Synthetic profiles. Only this test environment produces these readings.
    const now = new Date()
    const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Moscow' })
    for (let i = 0; i < 7; i++) {
      const day = date.format(now.getTime() - i * 86400000)
      for (const profileId of ['study', 'games']) {
        const ms = profileId === 'study' ? (25 + i) * 60000 : i === 3 ? null : i * 60000
        store.saveScreenTime({ profileId, day, ms, polledAt: now.toISOString() })
      }
    }
    sync = require('../sync/demo.cjs').connectDemo(store, { cloud })
    sync.ready.then(() => sync.publishScreenTime()).catch(() => {})
  } else {
    store.applyAssignment(exercise)
    store.applyAssignment(reading)
  }
  const dispatch = createEngine({
    store, childId: cloud?.childId ?? exercise.childId, tutor: demoTutor, afterAttempt: () => sync?.flush()
  })
  return {
    resume: () => sync?.resume() ?? Promise.resolve(),
    async request(operation, payload) {
      const result = await dispatch({ callerSid: 'demo', childId: cloud?.childId ?? exercise.childId, operation, payload })
      if (sync && operation === 'plan.list') {
        const waiting = new Set(store.pending(1000).map(entry => entry.progress.assignmentId))
        for (const item of result) item.waitingForSync = waiting.has(item.id)
      }
      return result
    },
    close: () => {
      if (sync) return sync.close().finally(() => store.close())
      store.close()
    }
  }
}
module.exports = { openDemo, exercise, reading, demoTutor }
