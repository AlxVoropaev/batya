const assert = require('node:assert/strict')

module.exports = async function testVoice(page, app) {
  await app.evaluate(({ net }) => {
    const original = net.fetch
    global.voiceTest = { count: 0 }
    net.fetch = async (url, opts) => {
      if (url !== 'https://api.openai.com/v1/audio/transcriptions') return original(url, opts)
      const form = await new Request(url, opts).formData()
      const file = form.get('file')
      if (file.type !== 'audio/webm' || file.size < 100 || form.get('model') !== 'gpt-transcribe') {
        return new Response('', { status: 400 })
      }
      global.voiceTest.count++
      if (global.voiceTest.wait) return new Promise((_, reject) => {
        opts.signal.addEventListener('abort', () => {
          global.voiceTest.aborted = true
          reject(Error('aborted'))
        })
      })
      return Response.json({ text: 'дробей' })
    }
  })
  await page.evaluate(() => {
    const devices = navigator.mediaDevices
    window.originalGetMedia = devices.getUserMedia.bind(devices)
    devices.getUserMedia = async constraints => {
      window.voiceStream = await window.originalGetMedia(constraints)
      return window.voiceStream
    }
  })
  const photo = await page.getAttribute('#preview img', 'src')
  const record = async () => {
    await page.click('#mic')
    await page.waitForSelector('#voice[data-stage=recording]', { timeout: 10000 })
    assert.deepEqual(await page.evaluate(() => window.voiceStream.getTracks().map(t => t.kind)), ['audio'])
    assert.equal(await page.isVisible('#send'), false)
  }
  const stopped = async () => {
    await page.waitForSelector('#voice', { state: 'hidden' })
    assert.equal(await page.evaluate(() => window.voiceStream.getTracks()[0].readyState), 'ended')
  }
  await page.fill('#question', 'Сложение')
  await record()
  await page.click('#find')
  await stopped()
  await page.keyboard.press('Escape')
  await record()
  await page.keyboard.press('Escape')
  await stopped()
  assert.equal(await page.inputValue('#question'), 'Сложение')
  assert.equal(await app.evaluate(() => global.voiceTest.count), 0)
  await record()
  await page.waitForFunction(() => document.querySelector('#voiceTime').textContent !== '0:00')
  await page.click('#confirmVoice')
  await stopped()
  assert.equal(await page.inputValue('#question'), 'Сложение дробей')
  assert.equal(await page.getAttribute('#preview img', 'src'), photo)
  assert.equal(await page.locator('#messages article').count(), 0)
  assert.equal(await app.evaluate(() => global.voiceTest.count), 1)
  await app.evaluate(() => { global.voiceTest.wait = true })
  await record()
  await page.waitForFunction(() => document.querySelector('#voiceTime').textContent !== '0:00')
  await page.click('#confirmVoice')
  await page.waitForSelector('#voice[data-stage=uploading]')
  await page.click('#cancelVoice')
  await stopped()
  await app.evaluate(() => new Promise((resolve, reject) => {
    const timer = setTimeout(() => { clearInterval(interval); reject(Error('Abort not received')) }, 3000)
    const interval = setInterval(() => {
      if (!global.voiceTest.aborted) return
      clearInterval(interval)
      clearTimeout(timer)
      resolve()
    }, 20)
  }))
  assert.equal(await page.inputValue('#question'), 'Сложение дробей')
  await page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('Denied', 'NotAllowedError') }
  })
  await page.click('#mic')
  await page.getByText(/Разреши доступ к микрофону/).waitFor()
  await page.evaluate(() => { navigator.mediaDevices.getUserMedia = window.originalGetMedia })
}
