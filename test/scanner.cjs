const assert = require('node:assert/strict')

module.exports = async function testScanner(page, app) {
  // Keep the scanner independent of the host laptop's hinge sensor.
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('lid-watch')
    ipcMain.handle('lid-watch', (event, watch) => {
      if (watch) event.sender.send('lid-angle', 85)
    })
  })
  const attachment = page.locator('#preview img')
  const before = await attachment.getAttribute('src')
  async function openPhoto() {
    await page.click('#scan')
    await page.waitForSelector('#guide', { timeout: 12000 })
    assert.equal(await page.getAttribute('#photoMode', 'aria-pressed'), 'true')
    assert.equal(await page.getAttribute('#deskMode', 'aria-pressed'), 'false')
    assert.equal(await page.isVisible('#deskSetup'), false)
  }
  await openPhoto()
  await page.click('#deskMode')
  await page.waitForSelector('#deskSetup')
  assert.deepEqual(await page.evaluate(() => {
    window.testStream = document.querySelector('#viewfinder').srcObject
    return window.testStream.getTracks().map(t => t.kind)
  }), ['video'])
  const stopped = () => page.waitForFunction(() => window.testStream.getTracks().every(t => t.readyState === 'ended'))
  const frame = page.locator('#deskMask polygon')
  const initial = await frame.boundingBox()
  await page.click('#zoomIn')
  assert.ok((await frame.boundingBox()).width < initial.width)
  await page.click('#zoomOut')
  await page.selectOption('#deskFormat', 'single')
  assert.ok((await frame.boundingBox()).width < initial.width * .7)
  const corner = page.locator('#deskCorners button').first()
  await corner.hover()
  const rect = await corner.boundingBox()
  const top = () => corner.evaluate(button => button.getBoundingClientRect().top -
    document.querySelector('#lens').getBoundingClientRect().top)
  const initialTop = await top()
  await page.mouse.down()
  await page.mouse.move(rect.x + 24, rect.y - 20, { steps: 4 })
  await page.mouse.up()
  assert.ok(await top() < initialTop - 20)
  await page.waitForSelector('#deskControls #startDesk')
  await page.click('#startDesk')
  await page.waitForSelector('#adjustDesk')
  // The desk preview is a live projection. Its four corners must map onto
  // the viewport, with the notebook upright from the writer's perspective.
  const projected = () => page.evaluate(() => {
    const video = document.querySelector('#viewfinder')
    const matrix = new DOMMatrix(video.style.transform)
    const points = document.querySelector('#deskMask polygon').points
    return Array.from(points, ({ x, y }) => {
      const p = matrix.transformPoint({ x: x * video.clientWidth, y: y * video.clientHeight })
      return [p.x / p.w / video.clientWidth, p.y / p.w / video.clientHeight]
        .map(n => Math.round(n * 100) / 100 || 0)
    })
  })
  assert.deepEqual(await projected(), [[1, 1], [0, 1], [0, 0], [1, 0]])
  await page.click('#flipDesk')
  assert.deepEqual(await projected(), [[0, 0], [1, 0], [1, 1], [0, 1]])
  await page.click('#adjustDesk')
  await page.click('#resetDesk')
  await page.waitForSelector('#deskSteps')
  await page.click('#startDesk')
  await page.click('#capture')
  await page.waitForSelector('#result')
  await stopped()
  const ratio = await page.locator('#result').evaluate(c => c.width / c.height)
  assert.ok(Math.abs(ratio - .75) < .002)
  await page.click('#retake')
  await page.waitForSelector('#adjustDesk')
  await page.keyboard.press('Escape')
  await openPhoto()
  await page.evaluate(() => { window.testStream = document.querySelector('#viewfinder').srcObject })
  await page.check('#delay')
  await page.click('#capture')
  await page.waitForSelector('#countdown')
  await page.keyboard.press('Escape')
  await stopped()
  assert.equal(await attachment.getAttribute('src'), before)
  assert.equal(await page.evaluate(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      stream.getTracks().forEach(t => t.stop())
      return false
    } catch (error) { return error.name === 'NotAllowedError' }
  }), true)

  // A synthetic page gives the detector a known sheet and the scanner a live track.
  const tilt = async value => {
    await app.evaluate(({ BrowserWindow }, angle) => {
      BrowserWindow.getAllWindows()[0].webContents.send('lid-angle', angle)
    }, value)
    await page.getByText('Крышка ' + value + '°').waitFor()
  }
  await page.evaluate(() => {
    const source = document.createElement('canvas')
    source.width = 1280
    source.height = 720
    const ctx = source.getContext('2d')
    ctx.fillStyle = '#815d44'
    ctx.fillRect(0, 0, 1280, 720)
    ctx.beginPath()
    ctx.moveTo(420, 42)
    ctx.lineTo(888, 95)
    ctx.lineTo(853, 677)
    ctx.lineTo(329, 640)
    ctx.closePath()
    ctx.fillStyle = '#fbf7ee'
    ctx.fill()
    ctx.clip()
    ctx.transform(1, 0.1, -0.1, 1, 425, 50)
    ctx.strokeStyle = '#a4bfda'
    ctx.lineWidth = 1.4
    ctx.beginPath()
    for (let y = 16; y < 630; y += 24) { ctx.moveTo(-80, y); ctx.lineTo(575, y) }
    for (let x = -60; x < 560; x += 24) { ctx.moveTo(x, -50); ctx.lineTo(x, 630) }
    ctx.stroke()
    ctx.fillStyle = '#253e8a'
    ctx.font = 'italic 32px serif'
    ctx.fillText('Домашняя работа', 88, 85)
    ctx.fillText('1)   2/7 + 3/7 = 5/7', 38, 156)
    ctx.fillText('2)   5/8 − 1/8 = 4/8', 38, 227)
    navigator.mediaDevices.enumerateDevices = async () => [
      { kind: 'videoinput', deviceId: 'virtual', label: 'Desk View Camera' },
      { kind: 'videoinput', deviceId: 'webcam', label: 'Test webcam' }
    ]
    navigator.mediaDevices.getUserMedia = async ({ video }) => {
      window.testCamera = video.deviceId?.exact
      window.testStream = source.captureStream(10)
      window.testStream.getVideoTracks()[0].getSettings = () => ({ deviceId: 'webcam' })
      // Emit a frame after the track has been connected to the video element.
      requestAnimationFrame(() => ctx.fillRect(38, 260, 100, 2))
      return window.testStream
    }
  })
  await page.click('#scan')
  await page.waitForSelector('#guide')
  await page.uncheck('#delay')
  assert.equal(await page.evaluate(() => window.testCamera), 'webcam')
  await page.click('#deskMode')
  await page.getByText('Крышка 85°').waitFor()
  await page.click('#findSheet')
  await page.getByText(/Проверь углы/).waitFor()
  await page.click('#saveSheet')
  await page.waitForSelector('#forgetSheet')
  const saved = await frame.getAttribute('points')
  assert.ok(Math.abs(parseFloat(saved) - 420 / 1280) < .02)
  await tilt(95)
  await page.getByText(/Верни крышку/).waitFor()
  await page.click('#findSheet')
  await corner.press('Shift+ArrowRight')
  await page.click('#saveSheet')
  await tilt(90)
  assert.ok(Math.abs(parseFloat(await frame.getAttribute('points')) - parseFloat(saved) - .015) < .001)
  await tilt(85)
  assert.equal(await frame.getAttribute('points'), saved)
  await page.selectOption('#deskFormat', 'spread')
  assert.equal(await page.locator('#forgetSheet').isVisible(), false)
  await page.selectOption('#deskFormat', 'single')
  assert.equal(await frame.getAttribute('points'), saved)
  await page.click('#startDesk')
  assert.deepEqual(await projected(), [[1, 1], [0, 1], [0, 0], [1, 0]])
  await page.click('#capture')
  await page.waitForSelector('#result')
  await stopped()
  assert.ok(Math.abs(await page.locator('#result').evaluate(c => c.width / c.height) - 210 / 297) < .002)
  await page.click('#retake')
  await page.click('#adjustDesk')
  await page.click('#forgetSheet')
  assert.equal(await page.evaluate(() => Object.keys(localStorage).some(k => k.startsWith('desk-v1:'))), false)
  await page.click('#photoMode')
  await page.click('#capture')
  await page.waitForSelector('#crop')
  await stopped()
  const handle = page.locator('#crop button').first()
  const start = await handle.boundingBox()
  const canvas = await page.locator('#original').boundingBox()
  assert.ok(start.x > canvas.x + canvas.width / 5)
  await handle.press('ArrowRight')
  assert.ok((await handle.boundingBox()).x > start.x)
  await page.click('#correct')
  const dims = () => page.locator('#result').evaluate(c => [c.width, c.height])
  const [width, height] = await dims()
  assert.ok(width < height && height > 500)
  await page.click('#turn')
  assert.deepEqual(await dims(), [height, width])
  await page.uncheck('#enhance')
  await page.click('#back')
  await page.click('#whole')
  await page.click('#correct')
  await page.click('#retake')
  await page.waitForSelector('#guide')
  await page.check('#delay')
  await page.click('#capture')
  await page.waitForSelector('#correct', { timeout: 8000 })
  await page.click('#correct')
  await page.check('#enhance')
  await page.click('#accept')
  const after = await attachment.getAttribute('src')
  assert.ok(after.startsWith('data:image/jpeg;base64,') && after !== before)
  assert.equal(await page.inputValue('#question'), 'Сложение дробей')
  assert.equal(await page.locator('#messages article').count(), 0)
  await page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('Denied', 'NotAllowedError') }
  })
  await page.click('#scan')
  await page.getByText(/Нет доступа к камере/).waitFor()
  await page.click('#scanner .dismiss')
  assert.equal(await attachment.getAttribute('src'), after)

  // Closing a pending permission prompt must also stop the late stream.
  await page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = () => new Promise(resolve => {
      window.finishPrompt = () => {
        window.testStream = document.createElement('canvas').captureStream()
        resolve(window.testStream)
      }
    })
  })
  await page.click('#scan')
  await page.waitForFunction(() => !!window.finishPrompt)
  await page.click('#scanner .dismiss')
  await page.evaluate(() => window.finishPrompt())
  await stopped()
}
