const $ = selector => document.querySelector(selector)
const limit = 120000

function meter(stream) {
  const canvas = $('#wave')
  const ctx = canvas.getContext('2d')
  const audio = new AudioContext()
  const source = audio.createMediaStreamSource(stream)
  const analyser = audio.createAnalyser()
  analyser.fftSize = 1024
  source.connect(analyser)
  const samples = new Float32Array(analyser.fftSize)
  const history = []
  const started = performance.now()
  function draw() {
    const seconds = Math.floor((performance.now() - started) / 1000)
    $('#voiceTime').textContent = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
    analyser.getFloatTimeDomainData(samples)
    let sum = 0
    for (const sample of samples) sum += sample * sample
    history.push(Math.min(1, Math.sqrt(sum / samples.length) * 7))
    const width = canvas.clientWidth
    const scale = window.devicePixelRatio
    if (canvas.width !== Math.round(width * scale) || canvas.height !== Math.round(36 * scale)) {
      canvas.width = Math.round(width * scale)
      canvas.height = Math.round(36 * scale)
    }
    ctx.setTransform(scale, 0, 0, scale, 0, 0)
    ctx.clearRect(0, 0, width, 36)
    ctx.strokeStyle = getComputedStyle(canvas).color
    ctx.lineWidth = 3
    ctx.lineCap = 'round'
    ctx.beginPath()
    for (let x = width - 3, i = history.length - 1; x > 0; x -= 6, i--) {
      const height = 0.3 + (history[i] || 0) * 15
      ctx.moveTo(x, 18 - height)
      ctx.lineTo(x, 18 + height)
    }
    ctx.stroke()
  }
  draw()
  const interval = setInterval(draw, 60)
  return () => {
    clearInterval(interval)
    source.disconnect()
    audio.close()
  }
}

function insertText(field, text) {
  const { selectionStart: start, selectionEnd: end, value } = field
  const prefix = /[\p{L}\p{N}.,!?:;»)]$/u.test(value.slice(0, start)) ? ' ' : ''
  const suffix = /^[\p{L}\p{N}]/u.test(value.slice(end)) ? ' ' : ''
  const insert = prefix + text + suffix
  if (value.length - (end - start) + insert.length > field.maxLength) return false
  field.setRangeText(insert, start, end, 'end')
  field.dispatchEvent(new Event('input', { bubbles: true }))
  return true
}

export function setupVoice({ question, notice, settings, busy }) {
  const bar = $('#voice')
  const confirm = $('#confirmVoice')
  const cancel = $('#cancelVoice')
  const placeholder = question.placeholder
  let current

  function stage(name, label) {
    bar.dataset.stage = name
    $('#voiceState').textContent = label
    $('#voiceTime').hidden = $('#wave').hidden = name !== 'recording'
    confirm.hidden = !['recording', 'ready'].includes(name)
    bar.hidden = false
    question.readOnly = true
    question.placeholder = name === 'uploading' ? 'Текст появится здесь. Проверь его перед отправкой.'
      : 'Нажми ✓, чтобы отправить запись в OpenAI для распознавания'
  }

  function release(session) {
    clearTimeout(session.timer)
    session.stopMeter?.()
    session.stopMeter = null
    if (session.recorder?.state === 'recording') session.recorder.stop()
    session.stream?.getTracks().forEach(track => track.stop())
    if (session.requesting) {
      session.requesting = false
      window.klodik.microphone(false)
    }
  }

  function close(message, focus = true) {
    if (!current) return
    const session = current
    current = null
    if (session.uploading) window.klodik.stop()
    release(session)
    bar.hidden = true
    delete bar.dataset.stage
    question.readOnly = false
    question.placeholder = placeholder
    if (focus) question.focus()
    if (message) notice(message)
  }

  async function recognize(session) {
    stage('uploading', 'Распознаю речь…')
    cancel.focus()
    try {
      const bytes = new Uint8Array(await session.blob.arrayBuffer())
      if (current !== session) return
      session.uploading = true
      const result = await window.klodik.transcribe(bytes)
      session.uploading = false
      if (current !== session) return
      if (result.error) {
        stage('ready', 'Повторить распознавание?')
        notice(result.error)
        return
      }
      if (!insertText(question, result.text)) return close('Вопрос слишком длинный. Сократи его и повтори диктовку.')
      close()
    } catch {
      if (current !== session) return
      session.uploading = false
      close('Не удалось распознать речь. Попробуй ещё раз.')
    }
  }

  async function start() {
    if (current) return
    if (busy()) return notice('Дождись ответа Клодика, чтобы начать диктовку.')
    const session = {}
    current = session
    stage('starting', 'Включаю микрофон…')
    cancel.focus()
    try {
      const status = await window.klodik.status()
      if (session !== current) return
      if (status === 'missing') {
        close()
        return settings('Для голосового ввода попроси взрослого добавить ключ OpenAI.')
      }
      if (status === 'unavailable-service') return close('Служба Клодика пока недоступна.')
      session.requesting = true
      const allowed = await window.klodik.microphone(true)
      if (session !== current) return
      if (!allowed) return close('Не удалось включить микрофон.')
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false })
      if (session !== current) return stream.getTracks().forEach(track => track.stop())
      session.stream = stream
      session.requesting = false
      window.klodik.microphone(false)
      const recorder = new MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 32000 })
      session.recorder = recorder
      const chunks = []
      const interrupted = () => {
        if (session === current) close('Запись прервалась. Проверь микрофон и попробуй снова.')
      }
      stream.getAudioTracks()[0].onended = interrupted
      recorder.onerror = interrupted
      recorder.ondataavailable = event => {
        if (session === current && event.data.size) chunks.push(event.data)
      }
      recorder.onstop = () => {
        if (session !== current) return
        release(session)
        session.blob = new Blob(chunks, { type: 'audio/webm' })
        if (!session.blob.size) return close('Запись пустая. Попробуй ещё раз.')
        if (session.confirmed) recognize(session)
        else stage('ready', 'Записано 2 минуты. Распознать?')
      }
      recorder.start()
      stage('recording', 'Запись')
      session.stopMeter = meter(stream)
      session.timer = setTimeout(() => release(session), limit)
      confirm.focus()
    } catch (error) {
      if (session !== current) return
      close(error.name === 'NotAllowedError' ? 'Разреши доступ к микрофону в настройках системы и попробуй снова.'
        : 'Не удалось включить микрофон. Проверь подключение и доступ к нему.')
    }
  }

  $('#mic').onclick = start
  cancel.onclick = () => close()
  confirm.onclick = () => {
    if (!current) return
    if (bar.dataset.stage === 'ready') return recognize(current)
    if (bar.dataset.stage !== 'recording') return
    current.confirmed = true
    stage('stopping', 'Завершаю запись…')
    release(current)
  }
  document.addEventListener('keydown', event => {
    if (current && event.key === 'Escape') {
      event.preventDefault()
      close()
    }
  })
  function stopIfListening() {
    if (['starting', 'recording'].includes(bar.dataset.stage)) close('', false)
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopIfListening()
  })
  document.addEventListener('beforetoggle', event => {
    if (event.target instanceof HTMLDialogElement && event.newState === 'open') stopIfListening()
  }, true)
  window.addEventListener('pagehide', () => close('', false))
  return { active: () => Boolean(current), cancel: () => close('', false) }
}
