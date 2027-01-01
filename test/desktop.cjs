const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { _electron } = require('playwright')

async function testDesktop() {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'batya-test-'))
  let app
  const errors = []
  async function launch(key) {
    const executablePath = process.env.BATYA_EXECUTABLE
    app = await _electron.launch({
      executablePath,
      args: ['--use-fake-device-for-media-stream', '--user-data-dir=' + profile, ...(executablePath ? [] : ['.'])],
      env: { ...process.env, OPENAI_API_KEY: key }
    })
    // Stub in the main process before interacting with the page. Never use a real key.
    await app.evaluate(({ net }) => {
      net.fetch = async (_, { body, signal }) => {
        const { input, instructions } = JSON.parse(body)
        const last = input.at(-1).content
        if (last === 'Останови') return new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(Error('aborted')))
        })
        if (last === 'Лимит') return new Response('', { status: 429 })
        const text = Array.isArray(last) && last[1]?.image_url.startsWith('data:image/jpeg') &&
          instructions.includes('Математика') && instructions.includes('LaTeX')
          ? '**Дроби**. Сравни \\(\\frac{1}{3}\\) и \\(\\frac{1}{6}\\).\n\\[\\sqrt{x^2+1}\\]\n<img src=x>'
          : 'Сообщений ' + input.length
        return Response.json({ output: [{ type: 'message', content: [{ text }] }] })
      }
    })
    const page = await app.firstWindow()
    page.setDefaultTimeout(5000)
    page.on('pageerror', err => errors.push(err.message))
    await page.waitForSelector('#subject svg')
    return page
  }
  try {
    let page = await launch('')
    await page.click('[data-start]:first-child')
    await page.keyboard.insertText('дроби')
    await page.press('#question', 'Enter')
    await page.waitForSelector('#prefs[open]')
    await page.press('#key', 'Escape')
    assert.match(await page.inputValue('#question'), /«дроби»/)
    assert.equal(await page.locator('#recent .item').count(), 0)
    await app.close()
    page = await launch('fake-for-desktop-test')
    await page.click('#subject')
    await page.click('#choices [data-subject="Математика"]')
    await page.setInputFiles('#file', 'build/icon.png')
    await page.waitForSelector('#preview img')
    await require('./voice.cjs')(page, app)
    await page.fill('#question', 'Сложение дробей')
    await require('./scanner.cjs')(page, app)
    await page.click('#send')
    await page.waitForSelector('.assistant strong')
    assert.equal(await page.locator('.assistant div img').count(), 0)
    await require('./answer.cjs')(page)
    await page.fill('#question', 'А с одинаковыми знаменателями?')
    await page.press('#question', 'Enter')
    await page.getByText('Сообщений 3').waitFor()
    await page.click('#temp')
    await page.fill('#question', 'Временный вопрос')
    await page.press('#question', 'Enter')
    await page.getByText('Сообщений 1').waitFor()
    await page.click('#theme')
    await app.close()
    page = await launch('fake-for-desktop-test')
    await page.waitForSelector('html.dark #recent .item')
    assert.equal(await page.locator('#recent .item').count(), 1)
    await page.click('#find')
    await page.fill('#query', 'знаменателями')
    await page.click('#results .row')
    await page.getByText('Сообщений 3').waitFor()
    await page.waitForSelector('.assistant .katex-display .katex-html')
    await page.fill('#question', 'Останови')
    await page.click('#send')
    await page.click('[title="Остановить"]')
    await page.getByText('Ответ остановлен.', { exact: false }).waitFor()
    await page.fill('#question', 'Лимит')
    await page.click('#send')
    await page.getByText(/Достигнут лимит/).waitFor()
    await page.hover('#recent .item')
    await page.click('#recent .icon')
    await page.click('#confirm')
    await page.waitForSelector('#recent p')
    await page.reload()
    await page.waitForSelector('#recent p')
    assert.deepEqual(errors, [])
    console.log('Desktop checks passed')
  } finally {
    await app?.close()
    await fs.rm(profile, { recursive: true, force: true })
  }
}
testDesktop().catch(error => { console.error(error); process.exitCode = 1 })
