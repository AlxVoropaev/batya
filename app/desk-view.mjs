import { pageMap, validCorners } from './page-image.mjs'
import { setupCalibration } from './desk-calibration.mjs'

const clamp = (n, low, high) => Math.min(high, Math.max(low, n))
const initial = single => single
  ? [[.37, .64], [.63, .64], [.74, .97], [.26, .97]]
  : [[.27, .64], [.73, .64], [.93, .97], [.07, .97]]

export function setupDesk(get) {
  const lens = get('lens')
  const video = get('viewfinder')
  const mask = get('deskMask')
  const shape = mask.querySelector('polygon')
  const handles = [...get('deskCorners').querySelectorAll('button')]
  const zoom = get('zoom')
  let corners = initial(), flipped = true, live = false, scale = 100, customized = false
  const calibration = setupCalibration(get, points => {
    corners = points
    scale = 100
    customized = true
    showInstructions(false)
    draw()
    display(live)
  }, () => corners)
  function aspect() {
    const ratio = calibration.calibrated() ? 297 / 210 : 4 / 3
    return get('deskFormat').value === 'single' ? 1 / ratio : ratio
  }

  function showInstructions(visible) {
    // Keep instructions and the zoom bar out of the way during precise alignment.
    get('deskSteps').hidden = !visible
    if (visible) {
      get('deskSetup').append(get('deskZoom'))
      get('deskSteps').append(get('startDesk'))
    } else {
      get('deskControls').append(get('deskZoom'), get('startDesk'))
    }
  }

  function draw() {
    shape.setAttribute('points', corners.join(' '))
    mask.querySelector('path').setAttribute('d', 'M0 0H1V1H0Z M' + corners.join('L') + 'Z')
    handles.forEach((button, i) => {
      button.style.left = 100 * corners[i][0] + '%'
      button.style.top = 100 * corners[i][1] + '%'
    })
    zoom.value = scale
    get('zoomOut').disabled = scale === 100
    get('zoomIn').disabled = scale === 230
  }

  function adjust(base, index, dx, dy) {
    if (index === -1) {
      const xs = base.map(p => p[0]), ys = base.map(p => p[1])
      dx = clamp(dx, .02 - Math.min(...xs), .98 - Math.max(...xs))
      dy = clamp(dy, .03 - Math.min(...ys), .97 - Math.max(...ys))
    }
    const next = base.map(([x, y], i) => index === -1 || i === index ?
      [clamp(x + dx, .02, .98), clamp(y + dy, .03, .97)] : [x, y])
    if (validCorners(next, 1, 1)) {
      calibration.edit()
      corners = next
      if (!customized) showInstructions(false)
      customized = true
    }
    draw()
  }

  const targets = [shape, ...handles]
  targets.forEach((item, n) => {
    let drag
    item.onpointerdown = event => {
      item.setPointerCapture(event.pointerId)
      drag = { x: event.clientX, y: event.clientY, corners }
      get('deskSetup').classList.add('dragging')
    }
    item.onpointermove = event => {
      if (!item.hasPointerCapture(event.pointerId)) return
      adjust(drag.corners, n - 1, (event.clientX - drag.x) / lens.clientWidth,
        (event.clientY - drag.y) / lens.clientHeight)
    }
    item.onlostpointercapture = () => get('deskSetup').classList.remove('dragging')
    item.onkeydown = event => {
      const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key]
      if (!direction) return
      event.preventDefault()
      const step = event.shiftKey ? .03 : .005
      adjust(corners, n - 1, step * direction[0], step * direction[1])
    }
  })

  function resize(value) {
    value = clamp(value, 100, 230)
    const centre = [0, 1].map(k => corners.reduce((sum, p) => sum + p[k], 0) / 4)
    const next = corners.map(point => point.map((v, k) =>
      clamp(centre[k] + (v - centre[k]) * scale / value, k ? .03 : .02, k ? .97 : .98)))
    if (validCorners(next, 1, 1)) {
      if (value !== scale) calibration.edit()
      corners = next
      scale = value
    }
    draw()
  }
  zoom.oninput = () => resize(zoom.valueAsNumber)
  get('zoomOut').onclick = () => resize(scale - 10)
  get('zoomIn').onclick = () => resize(scale + 10)

  function oriented() {
    // Laptop cameras face the writer, so the top of the notebook is nearest the lens.
    return flipped ? [...corners.slice(2), ...corners.slice(0, 2)] : corners
  }

  function project() {
    if (!live || !lens.clientWidth || !lens.clientHeight) return
    const { a, ux, uy, vx, vy, g, f } = pageMap(oriented())
    // CSS maps source pixels to the preview, the reverse of the sampling map.
    const map = new DOMMatrix([ux, uy, 0, g, vx, vy, 0, f, 0, 0, 1, 0, a[0], a[1], 0, 1])
    const w = lens.clientWidth, h = lens.clientHeight
    video.style.transform = new DOMMatrix().scale(w, h).multiply(map.inverse()).scale(1 / w, 1 / h).toString()
  }
  new ResizeObserver(project).observe(lens)

  function display(preview) {
    live = preview
    lens.style.setProperty('--aspect', live ? aspect() : video.videoWidth / video.videoHeight)
    video.style.transform = ''
    if (live) project()
    else draw()
  }
  function reset() {
    corners = initial(aspect() < 1)
    customized = false
    showInstructions(true)
    scale = 100
    flipped = true
    draw()
  }
  get('flipDesk').onclick = () => {
    flipped = !flipped
    project()
  }
  get('deskFormat').onchange = () => {
    calibration.changeFormat()
    if (!live && !customized) {
      corners = initial(aspect() < 1)
      const previousScale = scale
      scale = 100
      resize(previousScale)
    }
    display(live)
  }
  get('resetDesk').onclick = () => {
    calibration.manual()
    reset()
  }
  draw()
  return {
    display, reset, aspect, watch: calibration.watch,
    pixels: (w, h) => oriented().map(([x, y]) => [x * (w - 1), y * (h - 1)])
  }
}
