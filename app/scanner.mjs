import { fullFrame, validCorners, findPage, flatten, improveText } from './page-image.mjs'
import { setupDesk } from './desk-view.mjs'

export function setupScanner(attach, pickFile) {
  const dialog = document.querySelector('#scanner')
  const get = id => dialog.querySelector('#' + id)
  const video = get('viewfinder')
  const original = get('original')
  const result = get('result')
  const crop = get('crop')
  const handles = [...crop.querySelectorAll('button')]
  const countdown = get('countdown')
  const capture = get('capture')
  const hint = get('scanHint')
  const enhance = get('enhance')
  const desk = setupDesk(get)
  const cameras = get('cameras')
  let mode
  const stages = {
    loading: ['scanMessage'],
    error: ['scanMessage', 'pick', 'retake'],
    setup: ['lens', 'deskSetup', 'scanModes', 'resetDesk', 'deskFormat', 'calibration'],
    desk: ['lens', 'scanModes', 'adjustDesk', 'flipDesk', 'deskFormat', 'timerLabel', 'capture', 'calibration'],
    photo: ['lens', 'scanModes', 'guide', 'timerLabel', 'capture'],
    crop: ['crop', 'whole', 'retake', 'correct'],
    review: ['result', 'contrastLabel', 'turn', 'back', 'retake', 'accept']
  }
  let generation = 0, timer, points, page, rotation = 0

  function show(stage, description) {
    dialog.dataset.stage = stage
    hint.textContent = description
    for (const id of new Set(Object.values(stages).flat())) get(id).hidden = !stages[stage].includes(id)
    cameras.hidden = cameras.length < 2 || (get('scanModes').hidden && stage !== 'error')
  }

  function switchMode(next) {
    cancelTimer()
    mode = next
    get('photoMode').setAttribute('aria-pressed', String(mode === 'photo'))
    get('deskMode').setAttribute('aria-pressed', String(mode !== 'photo'))
    show(mode, {
      setup: '',
      desk: 'Положи тетрадь в рамку. Если текст вверх ногами, нажми «180°».',
      photo: 'Покажи страницу целиком. Держи тетрадь ровно и не закрывай текст пальцами.'
    }[mode])
    desk.watch(mode !== 'photo')
    desk.display(mode === 'desk')
    if (mode === 'setup') get('startDesk').focus()
    else capture.focus()
  }

  get('deskMode').onclick = get('adjustDesk').onclick = () => switchMode('setup')
  get('photoMode').onclick = () => switchMode('photo')
  get('startDesk').onclick = () => switchMode('desk')
  cameras.onchange = () => {
    desk.reset()
    if (mode === 'desk') mode = 'setup'
    start()
  }

  async function listCameras(current, selected) {
    const devices = await navigator.mediaDevices.enumerateDevices()
    if (current !== generation) return
    const sources = devices.filter(d => d.kind === 'videoinput' && d.deviceId && !isDeskCamera(d.label))
    cameras.replaceChildren(...sources.map((d, i) => new Option(d.label || 'Камера ' + (i + 1), d.deviceId)))
    cameras.value = selected || ''
    cameras.hidden = sources.length < 2
  }

  function cancelTimer() {
    clearInterval(timer)
    timer = null
    countdown.hidden = true
    get('delay').disabled = false
    capture.lastChild.textContent = 'Снять'
  }

  function stopCamera() {
    desk.watch(false)
    generation++
    cancelTimer()
    video.srcObject?.getTracks().forEach(track => track.stop())
    video.srcObject = null
    video.style.transform = ''
  }

  function clearImages() {
    page = points = null
    original.width = result.width = 0
    rotation = 0
  }

  function fail(message) {
    stopCamera()
    show('error', 'Можно попробовать ещё раз или выбрать фото с компьютера.')
    get('scanMessage').querySelector('span').textContent = message
    get('retake').textContent = 'Попробовать снова'
  }

  const isDeskCamera = label => /desk\s*view|обзор стола|вид на стол/i.test(label)

  async function start() {
    stopCamera()
    clearImages()
    const current = generation
    show('loading', 'Разреши доступ к камере, если появится запрос.')
    get('scanMessage').querySelector('span').textContent = 'Включаю камеру…'
    get('retake').textContent = 'Переснять'
    try {
      const devices = await navigator.mediaDevices.enumerateDevices().catch(() => [])
      if (current !== generation || !dialog.open) return
      const inputs = devices.filter(d => d.kind === 'videoinput')
      const regular = inputs.filter(d => d.deviceId && !isDeskCamera(d.label))
      let selected = regular.find(d => d.deviceId === cameras.value)?.deviceId
      if (!selected && inputs.some(d => isDeskCamera(d.label))) {
        selected = regular[0]?.deviceId
        if (!selected) throw new DOMException('No regular camera', 'NotFoundError')
      }
      const source = selected ? { deviceId: { exact: selected } } : { facingMode: 'user' }
      const requestVideo = source => navigator.mediaDevices.getUserMedia({
        audio: false, video: { width: { ideal: 1920 }, height: { ideal: 1080 }, ...source }
      })
      let stream = await requestVideo(source)
      if (isDeskCamera(stream.getVideoTracks()[0].label)) {
        stream.getTracks().forEach(track => track.stop())
        const options = await navigator.mediaDevices.enumerateDevices()
        if (current !== generation || !dialog.open) return
        const camera = options.find(d => d.kind === 'videoinput' && d.deviceId && !isDeskCamera(d.label))
        if (!camera) throw new DOMException('No regular camera', 'NotFoundError')
        stream = await requestVideo({ deviceId: { exact: camera.deviceId } })
        if (isDeskCamera(stream.getVideoTracks()[0].label)) {
          stream.getTracks().forEach(track => track.stop())
          throw new DOMException('No regular camera', 'NotFoundError')
        }
      }
      // A permission prompt may outlive the dialog, or even a second attempt.
      if (current !== generation || !dialog.open) {
        stream.getTracks().forEach(track => track.stop())
        return
      }
      video.srcObject = stream
      stream.getVideoTracks()[0].onended = () => {
        if (current === generation) fail('Камера отключилась.')
      }
      await video.play()
      if (current !== generation) return
      switchMode(mode)
      listCameras(current, stream.getVideoTracks()[0].getSettings().deviceId).catch(() => { cameras.hidden = true })
    } catch (error) {
      if (current !== generation) return
      const settings = window.klodik.mac ? 'Настройки системы → Конфиденциальность и безопасность → Камера' :
        'Параметры → Конфиденциальность и безопасность → Камера'
      const messages = {
        NotAllowedError: 'Нет доступа к камере. Проверь разрешения в системе. ' + settings + '.',
        NotFoundError: 'Камера не найдена. Проверь подключение.',
        NotReadableError: 'Возможно, камера занята. Закрой другие приложения с видео.'
      }
      fail(messages[error.name] || 'Не удалось включить камеру.')
    }
  }

  function drawCorners() {
    const w = original.width - 1, h = original.height - 1
    get('outline').setAttribute('viewBox', '0 0 ' + w + ' ' + h)
    get('outline').querySelector('polygon').setAttribute('points', points.join(' '))
    handles.forEach((handle, i) => {
      handle.style.left = 100 * points[i][0] / w + '%'
      handle.style.top = 100 * points[i][1] / h + '%'
    })
  }

  function move(i, x, y) {
    const next = points.slice()
    next[i] = [Math.max(0, Math.min(original.width - 1, x)), Math.max(0, Math.min(original.height - 1, y))]
    if (!validCorners(next, original.width, original.height)) return
    points = next
    drawCorners()
  }

  handles.forEach((handle, i) => {
    handle.onpointerdown = event => handle.setPointerCapture(event.pointerId)
    handle.onpointermove = event => {
      if (!handle.hasPointerCapture(event.pointerId)) return
      const rect = original.getBoundingClientRect()
      move(i, (event.clientX - rect.left) / rect.width * (original.width - 1),
        (event.clientY - rect.top) / rect.height * (original.height - 1))
    }
    handle.onkeydown = event => {
      const delta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key]
      if (!delta) return
      event.preventDefault()
      const step = event.shiftKey ? 15 : 2
      move(i, points[i][0] + step * delta[0], points[i][1] + step * delta[1])
    }
  })

  function edit() {
    show('crop', 'Перетащи четыре точки к углам страницы. Лишнее за рамкой обрежется.')
    drawCorners()
    get('correct').focus()
  }

  function shoot() {
    if (!video.videoWidth || !video.videoHeight || video.readyState < 2) {
      fail('Не удалось получить кадр с камеры.')
      return
    }
    const scale = Math.min(1, 2400 / Math.max(video.videoWidth, video.videoHeight))
    original.width = Math.round(video.videoWidth * scale)
    original.height = Math.round(video.videoHeight * scale)
    try {
      original.getContext('2d').drawImage(video, 0, 0, original.width, original.height)
    } catch {
      fail('Не удалось получить кадр с камеры.')
      return
    }
    stopCamera()
    if (mode === 'desk') {
      // Discard everything outside the selected area, including for later recropping.
      const { width, height } = original
      const frame = original.getContext('2d').getImageData(0, 0, width, height)
      page = flatten(frame, desk.pixels(width, height), desk.aspect())
      original.width = page.width
      original.height = page.height
      original.getContext('2d').putImageData(new ImageData(page.data, page.width, page.height), 0, 0)
      crop.style.setProperty('--ratio', page.width / page.height)
      points = fullFrame(page.width, page.height)
      preview()
      get('accept').focus()
      return
    }
    crop.style.setProperty('--ratio', original.width / original.height)
    const small = document.createElement('canvas')
    small.width = 300
    small.height = Math.round(300 * original.height / original.width)
    const ctx = small.getContext('2d')
    ctx.drawImage(original, 0, 0, small.width, small.height)
    const detected = findPage(ctx.getImageData(0, 0, small.width, small.height))
    points = detected?.map(([x, y]) => [
      x * (original.width - 1) / (small.width - 1), y * (original.height - 1) / (small.height - 1)
    ]) || fullFrame(original.width, original.height)
    edit()
  }

  function preview() {
    result.width = rotation % 2 ? page.height : page.width
    result.height = rotation % 2 ? page.width : page.height
    const copy = new ImageData(page.data.slice(), page.width, page.height)
    if (enhance.checked) improveText(copy)
    const buffer = document.createElement('canvas')
    buffer.width = page.width
    buffer.height = page.height
    buffer.getContext('2d').putImageData(copy, 0, 0)
    const ctx = result.getContext('2d')
    ctx.translate(result.width / 2, result.height / 2)
    ctx.rotate(rotation * Math.PI / 2)
    ctx.drawImage(buffer, -page.width / 2, -page.height / 2)
    show('review', 'Проверь, что текст читается и в кадре нет личных данных.')
  }

  document.querySelector('#scan').onclick = () => {
    mode = 'photo'
    dialog.showModal()
    start()
  }
  dialog.onclose = () => {
    if (dialog.open) return
    stopCamera()
    clearImages()
  }
  window.addEventListener('pagehide', stopCamera)
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && dialog.open && !points) dialog.close()
  })
  get('pick').onclick = () => {
    dialog.close()
    pickFile()
  }
  get('retake').onclick = start
  capture.onclick = () => {
    if (!dialog.open || !video.srcObject) return
    if (timer) return cancelTimer()
    if (!get('delay').checked) return shoot()
    countdown.hidden = false
    countdown.textContent = '3'
    get('delay').disabled = true
    capture.lastChild.textContent = 'Отменить'
    timer = setInterval(() => {
      if (countdown.textContent === '1') shoot()
      else countdown.textContent = Number(countdown.textContent) - 1
    }, 1000)
  }
  get('whole').onclick = () => {
    points = fullFrame(original.width, original.height)
    drawCorners()
  }
  get('correct').onclick = () => {
    page = flatten(original.getContext('2d').getImageData(0, 0, original.width, original.height), points)
    preview()
    get('accept').focus()
  }
  get('turn').onclick = () => {
    rotation = (rotation + 1) % 4
    preview()
  }
  enhance.onchange = preview
  get('back').onclick = edit
  get('accept').onclick = () => {
    let jpeg = result.toDataURL('image/jpeg', 0.9)
    if (jpeg.length > 4_000_000) jpeg = result.toDataURL('image/jpeg', 0.75)
    if (jpeg.length > 4_000_000 || !jpeg.startsWith('data:image/jpeg;base64,')) {
      hint.textContent = 'Снимок слишком большой. Попробуй сузить границы.'
      return
    }
    dialog.close()
    attach(jpeg)
  }
}
