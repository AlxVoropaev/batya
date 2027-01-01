const maxBytes = 2 * 1024 * 1024

function isRecording(bytes) {
  return bytes instanceof Uint8Array && bytes.length > 4 && bytes.length <= maxBytes &&
    bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3
}

async function transcribe(bytes, key, signal, net) {
  if (!isRecording(bytes)) return { error: 'Не удалось прочитать запись. Попробуй ещё раз.' }
  const timeout = AbortSignal.timeout(60000)
  try {
    const form = new FormData()
    form.set('model', 'gpt-transcribe')
    form.set('file', new Blob([bytes], { type: 'audio/webm' }), 'voice.webm')
    // Send the same multipart bytes and matching boundary via Electron and the service.
    const multipart = new Response(form)
    const response = await net.fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST', credentials: 'omit', redirect: 'error',
      signal: AbortSignal.any([signal, timeout]),
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': multipart.headers.get('content-type') },
      body: await multipart.arrayBuffer()
    })
    if (response.status === 401) return { error: 'OpenAI не принял ключ. Проверь настройки.' }
    if (response.status === 429) return { error: 'Достигнут лимит OpenAI. Попробуй позже.' }
    if (!response.ok) return { error: 'Не удалось распознать речь. Код ' + response.status + '.' }
    const result = await response.json()
    const text = typeof result?.text === 'string' && result.text.trim()
    return text ? { text } : { error: 'Не расслышал. Попробуй сказать ещё раз.' }
  } catch {
    if (signal.aborted) return { error: 'Распознавание отменено.' }
    if (timeout.aborted) return { error: 'Не дождался распознавания. Попробуй ещё раз.' }
    return { error: 'Не удалось распознать речь. Проверь подключение к интернету.' }
  }
}

module.exports = { transcribe, isRecording, maxBytes }
