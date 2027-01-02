const fs = require('node:fs')
const path = require('node:path')
const { subjects } = require('./subjects.mjs')

const defaultModel = 'gpt-6.2-sol'
const instructions = fs.readFileSync(path.join(__dirname, 'KLODIK.md'), 'utf8').trim()
if (!instructions) throw Error('KLODIK.md is empty')

function requestBody({ subject, messages }, model = defaultModel) {
  if (typeof subject !== 'string' || subject.length > 40 ||
      !Array.isArray(messages) || messages.at(-1)?.role !== 'user') throw Error('input')
  let images = 0
  // Bound context and image costs even in long conversations.
  const recent = messages.slice(-20)
  if (recent[0].role === 'assistant') recent.shift()
  const input = recent.reverse().map(({ role, text, photo }) => {
    if (!['user', 'assistant'].includes(role) || typeof text !== 'string' ||
        text.length > 16000 || (!text.trim() && !photo)) throw Error('input')
    if (!photo) return { role, content: text }
    if (role !== 'user' || typeof photo !== 'string' || photo.length > 4_000_000 ||
        !/^data:image\/jpeg;base64,[a-zA-Z0-9+/]+=*$/.test(photo)) throw Error('input')
    if (++images > 2) return { role, content: text || '[Предыдущее фото пропущено]' }
    const content = [{ type: 'input_image', image_url: photo, detail: 'auto' }]
    if (text) content.unshift({ type: 'input_text', text })
    return { role, content }
  }).reverse()
  // Only a known subject may be appended to the application instructions.
  const context = Object.hasOwn(subjects, subject) ? '\n\nПредмет: ' + subject : ''
  const body = { model, store: false, instructions: instructions + context, input }
  // An explicitly configured alternative may not support reasoning parameters.
  if (model === defaultModel) body.reasoning = { effort: 'medium' }
  return body
}

async function ask(data, key, signal, net, { model = process.env.OPENAI_MODEL || defaultModel, maxOutputTokens } = {}) {
  let body
  try {
    body = requestBody(data, model)
    if (maxOutputTokens) body.max_output_tokens = maxOutputTokens
  } catch {
    return { error: 'Проверь длину сообщения и размер фото.' }
  }
  const timeout = AbortSignal.timeout(90000)
  try {
    // Use Chromium's certificate verification and proxy settings for the desktop app.
    const response = await net.fetch('https://api.openai.com/v1/responses', {
      method: 'POST', signal: AbortSignal.any([signal, timeout]),
      credentials: 'omit', redirect: 'error',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify(body)
    })
    if (response.status === 401) return { error: 'OpenAI не принял ключ. Проверь его в настройках.' }
    if (response.status === 429) return { error: 'Достигнут лимит OpenAI. Попробуй позже или проверь баланс.' }
    if (!response.ok) return { error: 'OpenAI не смог обработать запрос. Код ' + response.status + '.' }
    const result = await response.json()
    if (!Array.isArray(result?.output)) return { error: 'Неожиданный формат ответа OpenAI.' }
    const text = result.output.filter(item => item?.type === 'message')
      .flatMap(item => item.content).map(part => part?.text || part?.refusal).join('\n').trim()
    if (text) return { text }
    return { error: 'Пришёл пустой ответ. Попробуй ещё раз.' }
  } catch (error) {
    if (signal.aborted) return { error: 'Ответ остановлен.' }
    if (timeout.aborted || error.name === 'TimeoutError' || error.message?.includes('ERR_TIMED_OUT')) {
      return { error: 'Истекло время ожидания ответа OpenAI. Попробуй ещё раз.' }
    }
    if (error.message?.includes('ERR_CERT_')) return { error: 'Не удалось проверить сертификат соединения с OpenAI.' }
    if (error instanceof SyntaxError) return { error: 'Неожиданный формат ответа OpenAI.' }
    return { error: 'Нет связи с OpenAI. Проверь интернет и попробуй ещё раз.' }
  }
}

module.exports = { defaultModel, requestBody, ask }
