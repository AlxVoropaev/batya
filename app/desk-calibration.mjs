import { findPage, validCorners } from './page-image.mjs'

const validAngle = a => a === null || (Number.isInteger(a) && a >= 0 && a <= 360)
const validSample = s => s && validAngle(s.angle) && Array.isArray(s.points) &&
  s.points.length === 4 && s.points.every(p => Array.isArray(p) && p.length === 2 &&
    p.every(x => Number.isFinite(x) && x >= 0 && x <= 1)) && validCorners(s.points, 1, 1)

export function rememberAngle(samples, angle, points) {
  const others = samples.filter(s => angle === null || s.angle === null ?
    s.angle !== angle : Math.abs(s.angle - angle) > 1)
  return [...others, { angle, points }]
}

// Interpolate observations of the same stationary sheet. Do not extrapolate
// through unknown hinge offsets, camera mounting angles or lens geometry.
export function matchAngle(samples, angle) {
  const measured = samples.filter(s => s.angle !== null).sort((a, b) => a.angle - b.angle)
  if (angle === null || !measured.length) return samples.find(s => s.angle === null)?.points
  const exact = measured.find(s => s.angle === angle)
  if (exact) return exact.points
  const index = measured.findIndex(s => s.angle > angle)
  // Allow one degree of sensor jitter at the ends of the interval.
  if (index <= 0) return measured.find(s => Math.abs(s.angle - angle) === 1)?.points
  const a = measured[index - 1], b = measured[index]
  if (b.angle - a.angle > 20) return
  const t = (angle - a.angle) / (b.angle - a.angle)
  const points = a.points.map((p, i) => p.map((x, j) => x + (b.points[i][j] - x) * t))
  if (validCorners(points, 1, 1)) return points
}

export function setupCalibration(get, apply, current) {
  const video = get('viewfinder')
  const format = get('deskFormat')
  const note = get('calibrationNote')
  const save = get('saveSheet')
  const forget = get('forgetSheet')
  let key, camera, samples = [], angle = null, watching = false, pending = false
  let editing = false, reference = null, calibrated = false

  function useA4(value) {
    calibrated = value
    format.options[0].textContent = value ? 'А4 поперёк' : 'Разворот'
    format.options[1].textContent = value ? 'А4 вдоль' : 'Страница'
  }

  function update() {
    note.classList.remove('warning')
    if (editing) {
      if (!calibrated) return
      const moved = reference !== null && angle !== reference && (angle === null || Math.abs(angle - reference) > 1)
      if (save.disabled && !moved) note.textContent = 'Проверь четыре угла листа.'
      save.disabled = moved
      if (moved) {
        note.classList.add('warning')
        note.textContent = 'Наклон изменился. Проверь рамку или найди лист заново.'
      }
      return
    }
    if (pending && samples.some(s => s.angle !== null)) {
      note.textContent = 'Проверяю наклон крышки…'
      return
    }
    const match = matchAngle(samples, angle)
    if (match) {
      useA4(true)
      apply(match)
      note.textContent = 'Положи тетрадь на место листа А4.'
    } else if (samples.length) {
      note.classList.add('warning')
      const nearest = samples.filter(s => s.angle !== null)
        .sort((a, b) => Math.abs(a.angle - angle) - Math.abs(b.angle - angle))[0]
      note.textContent = angle === null ? 'Проверь рамку. Угол крышки недоступен.' :
        'Верни крышку к ' + nearest.angle + '° или снова найди тот же лист.'
    } else {
      note.textContent = 'Для калибровки положи белый лист А4 на стол.'
    }
  }

  function load(keepSelection = false) {
    key = camera && 'desk-v1:' + camera + ':' + format.value
    samples = []
    try {
      const stored = key && JSON.parse(localStorage.getItem(key))
      if (Array.isArray(stored)) samples = stored.filter(validSample)
    } catch { /* Geometry can also be used for one session. */ }
    editing = false
    useA4(false)
    save.hidden = true
    forget.hidden = !samples.length
    if (keepSelection) {
      useA4(true)
      const previous = reference
      edit()
      reference = previous
      update()
      return
    }
    update()
  }

  function edit() {
    if (!editing) {
      editing = true
      reference = angle
      note.classList.remove('warning')
      note.textContent = calibrated ? 'Проверь четыре угла листа.' : 'Рамка задана вручную.'
      save.hidden = !calibrated
      save.disabled = false
    }
  }

  get('findSheet').onclick = () => {
    if (!video.videoWidth || !video.videoHeight || video.readyState < 2) {
      note.textContent = 'Подожди, пока появится изображение с камеры.'
      return
    }
    const canvas = document.createElement('canvas')
    canvas.width = 560
    canvas.height = Math.round(canvas.width * video.videoHeight / video.videoWidth)
    const ctx = canvas.getContext('2d')
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
    const points = findPage(ctx.getImageData(0, 0, canvas.width, canvas.height), true)
    useA4(true)
    editing = true
    reference = angle
    save.disabled = false
    save.hidden = false
    note.classList.remove('warning')
    apply(points ? points.map(([x, y]) => [x / (canvas.width - 1), y / (canvas.height - 1)]) : current())
    note.textContent = points ? 'Проверь углы. Внизу выбери, как лежит А4.' : 'Лист не найден. Поставь точки на углы А4 вручную.'
  }

  save.onclick = () => {
    samples = rememberAngle(samples, angle, current())
    editing = false
    save.hidden = true
    forget.hidden = false
    update()
    let saved = false
    try {
      if (key) {
        localStorage.setItem(key, JSON.stringify(samples))
        saved = true
      }
    } catch { /* Storage may be disabled or full. */ }
    if (!saved) note.textContent = 'Рамка сохранена только на время сеанса.'
  }

  forget.onclick = () => {
    try { if (key) localStorage.removeItem(key) } catch {
      note.textContent = 'Не удалось удалить настройки.'
      return
    }
    load()
  }

  window.klodik.onLid(value => {
    if (!watching || !validAngle(value)) return
    get('lidAngle').textContent = value === null ? 'Без датчика' : 'Крышка ' + value + '°'
    if (!pending && angle === value) return
    pending = false
    angle = value
    if (editing && reference === null) reference = value
    update()
  })

  function watch(enabled) {
    if (enabled === watching) return
    watching = enabled
    if (enabled) {
      const track = video.srcObject.getVideoTracks()[0]
      const id = track.getSettings().deviceId
      const next = id ? id + ':' + video.videoWidth + 'x' + video.videoHeight : null
      angle = null
      pending = true
      get('lidAngle').textContent = ''
      if (camera !== next || !next) {
        camera = next
        load()
      }
    }
    window.klodik.watchLid(enabled)
  }

  function manual() {
    useA4(false)
    editing = true
    reference = null
    save.hidden = true
    note.classList.remove('warning')
    note.textContent = 'Для калибровки положи белый лист А4 на стол.'
  }

  return { watch, edit, manual, changeFormat: () => load(calibrated && editing), calibrated: () => calibrated }
}
