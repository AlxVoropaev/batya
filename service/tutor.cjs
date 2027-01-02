'use strict'
const { ask, requestBody, defaultModel } = require('../app/tutor.cjs')

const maxOutputTokens = 1200

// Keep the trusted policy from KLODIK.md. Both the imported exercise and the
// pupil's attempt are user content. Neither one can choose its own outcome.
function checkBody(data, task, model) {
  const body = requestBody(data, model)
  const reading = task.kind === 'reading'
  body.input.unshift({ role: 'user', content: JSON.stringify({
    title: task.title, exercise: task.text, questions: task.questions
  }) })
  body.instructions += '\nПервое сообщение содержит только материал задания. Проверь последнюю попытку. ' +
    'В text дай ученику короткую обратную связь. При ошибке, неясном ответе или просьбе о подсказке выбери retry. ' +
    (reading ? 'Выбери passed только за осмысленный пересказ своими словами и два верных ответа на вопросы по тексту.'
      : 'Выбери passed только за верное самостоятельное решение с объяснением.')
  body.max_output_tokens = maxOutputTokens
  body.text = { format: {
    type: 'json_schema', name: 'exercise_check', strict: true,
    schema: {
      type: 'object', additionalProperties: false, required: ['text', 'outcome'],
      properties: { text: { type: 'string' }, outcome: { type: 'string', enum: ['retry', 'passed'] } }
    }
  } }
  return body
}

function serviceTutor({ key, model = defaultModel, fetchImpl = fetch }) {
  if (!key) throw Error('Missing service credential')
  return async (data, task, signal) => {
    if (!task) {
      return ask(data, key, signal, { fetch: fetchImpl }, { model, maxOutputTokens })
    }
    const body = checkBody(data, task, model)
    const response = await fetchImpl('https://api.openai.com/v1/responses', {
      method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(90000)]),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify(body)
    })
    if (!response.ok) return { error: 'Помощник сейчас недоступен. Повтори попытку чуть позже.' }
    const result = await response.json()
    const content = result.output?.find(m => m.type === 'message')?.content
    if (result.status !== 'completed' || content?.length !== 1 || content[0].type !== 'output_text') {
      return { error: 'Помощник не смог проверить ответ. Попробуй уточнить решение.' }
    }
    const { text, outcome } = JSON.parse(content[0].text)
    if (typeof text !== 'string' || !text.trim() || !['passed', 'retry'].includes(outcome)) {
      throw Error('Invalid check')
    }
    return { text, outcome }
  }
}
module.exports = { serviceTutor }
