const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { _electron } = require('playwright')

async function testPlan() {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'klodik-plan-ui-'))
  let app
  const errors = []
  const artifacts = process.env.KLODIK_UI_ARTIFACTS
  if (artifacts) await fs.mkdir(artifacts, { recursive: true })
  try {
    app = await _electron.launch({
      args: ['--user-data-dir=' + profile, '.'],
      env: { ...process.env, KLODIK_PLAN_DEMO: '', KLODIK_PLAN_SYNC: '', KLODIK_SERVICE: '', OPENAI_API_KEY: '' }
    })
    const page = await app.firstWindow()
    page.setDefaultTimeout(7000)
    page.on('pageerror', error => errors.push(error.message))
    await page.waitForSelector('#subject svg')
    assert.equal(await page.locator('#planButton').isVisible(), false)
    await app.evaluate(({ ipcMain }) => {
      const state = globalThis.planTest = {
        version: 1, failNext: true, requests: [],
        text: 'У Лены 18 км пути. Она прошла половину. Сколько километров осталось? Объясни свой ответ.'
      }
      for (const name of ['plan-enabled', 'plan-list', 'status', 'ask']) ipcMain.removeHandler(name)
      ipcMain.handle('plan-enabled', () => true)
      ipcMain.handle('status', () => 'service')
      ipcMain.handle('plan-list', () => [{
        id: 'half', childId: 'demo', title: 'Половина пути', text: state.text,
        source: 'parent', version: state.version, dueAt: null, cancelled: false,
        progress: state.progress || null, waitingForSync: true
      }, {
        id: 'river', childId: 'demo', title: 'Чтение у реки',
        text: 'После дождя Лена дошла до реки и увидела мост. ' + 'Дорога была мокрой. '.repeat(380),
        source: 'parent', version: 1, dueAt: null, cancelled: false,
        kind: 'reading', questions: ['Что Лена увидела у реки?', 'Почему дорога была мокрой?']
      }])
      ipcMain.handle('ask', (_, data) => {
        state.requests.push(structuredClone(data))
        if (state.failNext) {
          state.failNext = false
          return { error: 'Нет связи с моделью. Попробуй ещё раз.' }
        }
        const progress = { version: data.assignment.version, outcome: 'passed', attemptNo: 1 }
        state.progress = progress
        return { text: data.assignment.id === 'river' ? 'Ты пересказал текст и ответил на оба вопроса.' : 'Верно. Ты нашёл половину пути.', progress }
      })
    })
    await page.reload()
    await page.waitForSelector('#planButton')
    await page.fill('#question', 'Черновик своего вопроса')
    await page.click('#planButton')
    await page.getByText(/Изменения сохранены на ноутбуке/).waitFor()
    await page.locator('#planList').getByRole('button', { name: /Половина пути/ }).click()
    assert.equal(await page.inputValue('#question'), '')
    assert.equal(await page.locator('#messages .user').count(), 0)
    assert.match(await page.textContent('#assignmentText'), /Лены 18 км/)
    assert.match(await page.textContent('#assignmentMeta'), /Версия 1/)
    await page.fill('#question', 'Осталось 9 км, потому что половина от 18 равна 9.')
    await page.setInputFiles('#file', 'build/icon.png')
    await page.waitForSelector('#preview img')
    await page.click('#new')
    assert.equal(await page.locator('#assignmentContext').isVisible(), false)
    await page.click('#recent .row', { position: { x: 50, y: 10 } })
    assert.match(await page.inputValue('#question'), /Осталось 9 км/)
    assert.equal(await page.locator('#preview').isVisible(), true)
    await page.click('#send')
    await page.getByText('Нет связи с моделью. Попробуй ещё раз.', { exact: false }).waitFor()
    assert.equal(await page.locator('#messages .user').count(), 1)
    assert.equal(await page.locator('#messages .user img').count(), 1)
    await page.fill('#question', 'Ещё один черновик')
    await page.getByRole('button', { name: 'Повторить', exact: true }).click()
    await page.getByText('Верно. Ты нашёл половину пути.').waitFor()
    assert.match(await page.textContent('#assignmentStatus'), /Проверено/)
    assert.equal(await page.inputValue('#question'), 'Ещё один черновик')
    assert.equal(await page.locator('#messages .user').count(), 1)
    const requests = await app.evaluate(() => globalThis.planTest.requests)
    assert.equal(requests.length, 2)
    assert.equal(requests[0].assignment.attemptId, requests[1].assignment.attemptId)
    assert.equal(requests[0].messages[0].photo, requests[1].messages[0].photo)
    assert.equal(requests[0].messages[0].text.includes('У Лены'), false)
    assert.equal(requests[0].assignment.id, 'half')
    await app.evaluate(() => { globalThis.planTest.version = 2 })
    await page.click('#send')
    await page.getByText('Задание изменилось. Открой новую версию в списке заданий.', { exact: true }).waitFor()
    assert.equal(await page.inputValue('#question'), 'Ещё один черновик')
    assert.equal(await app.evaluate(() => globalThis.planTest.requests.length), 2)
    await page.click('#assignmentPlan')
    await page.locator('#planList').getByRole('button', { name: /Половина пути/ }).click()
    assert.match(await page.textContent('#assignmentMeta'), /Версия 2/)
    assert.equal(await page.inputValue('#question'), '')
    assert.equal(await page.locator('#messages .user').count(), 0)
    await page.click('#settings')
    await page.waitForSelector('#prefs[open]')
    assert.equal(await page.locator('#key').isVisible(), false)
    assert.match(await page.textContent('#state'), /служба Клодика/)
    await page.press('#prefs', 'Escape')
    await page.click('#planButton')
    await page.locator('#planList').getByRole('button', { name: /Чтение у реки/ }).click()
    await page.waitForSelector('#readingDialog[open]')
    assert.ok((await page.textContent('#readingText')).length > 7000)
    await page.getByRole('button', { name: 'Проверить чтение', exact: true }).click()
    await page.getByText('Добавь пересказ и ответы на оба вопроса. Черновик сохранён.').waitFor()
    assert.equal(await app.evaluate(() => globalThis.planTest.requests.length), 2)
    await page.fill('#readingRetelling', 'Лена шла к реке после дождя и заметила мост.')
    await page.fill('#readingAnswer1', 'Она увидела мост.')
    await page.getByRole('button', { name: 'Закрыть чтение', exact: true }).click()
    await page.click('#openReading')
    assert.match(await page.inputValue('#readingRetelling'), /Лена шла к реке/)
    assert.equal(await page.inputValue('#readingAnswer1'), 'Она увидела мост.')
    await page.getByRole('button', { name: 'Проверить чтение', exact: true }).click()
    await page.getByText('Добавь пересказ и ответы на оба вопроса. Черновик сохранён.').waitFor()
    assert.equal(await app.evaluate(() => globalThis.planTest.requests.length), 2)
    await page.fill('#readingAnswer2', 'Перед этим прошёл дождь.')
    await page.getByRole('button', { name: 'Проверить чтение', exact: true }).click()
    await page.getByText('Ты пересказал текст и ответил на оба вопроса.').waitFor()
    const reading = await app.evaluate(() => globalThis.planTest.requests.at(-1))
    assert.equal(reading.assignment.id, 'river')
    assert.match(reading.messages[0].text, /^Пересказ: .*\nОтвет 1: .*\nОтвет 2: /)
    assert.equal(reading.messages[0].text.includes('Дорога была мокрой'), false)
    assert.equal(reading.messages.length, 1)
    assert.match(await page.textContent('#assignmentStatus'), /Проверено/)
    assert.deepEqual(errors, [])
    await app.close()
    app = await _electron.launch({
      args: ['--user-data-dir=' + profile, '.'],
      env: { ...process.env, KLODIK_PLAN_DEMO: '1', KLODIK_PLAN_SYNC: '', OPENAI_API_KEY: '', KLODIK_MOCK: '' }
    })
    const demo = await app.firstWindow()
    demo.setDefaultTimeout(7000)
    demo.on('pageerror', error => errors.push(error.message))
    await demo.waitForSelector('#planButton')
    await demo.click('#planButton')
    await demo.locator('#planList').getByRole('button', { name: /Половина пути/ }).click()
    await demo.fill('#question', 'Думаю, осталось 18 км.')
    await demo.click('#send')
    await demo.getByText('Представь путь как две равные части. Как найти длину одной из них?').waitFor()
    assert.match(await demo.textContent('#assignmentStatus'), /Есть что поправить/)
    await demo.fill('#question', 'Половина от 18 км равна 9 км. Осталось 9 км.')
    await demo.click('#send')
    await demo.getByText('Верно! Обе половины пути равны. Хорошо, что ты объяснил решение.').waitFor()
    assert.match(await demo.textContent('#assignmentStatus'), /Проверено/)
    await demo.click('#planButton')
    if (artifacts) await demo.screenshot({ path: path.join(artifacts, 'plan-list.png') })
    await demo.locator('#planList').getByRole('button', { name: /Чтение у реки/ }).click()
    await demo.waitForSelector('#readingDialog[open]')
    if (artifacts) await demo.screenshot({ path: path.join(artifacts, 'reading-text.png') })
    await demo.fill('#readingRetelling', 'Ребята пришли к реке, увидели мост и вернулись в дом, когда пошёл дождь.')
    await demo.fill('#readingAnswer1', 'Они увидели старый деревянный мост.')
    await demo.fill('#readingAnswer2', 'Потому что начался сильный дождь.')
    if (artifacts) await demo.screenshot({ path: path.join(artifacts, 'reading-answers.png') })
    await demo.getByRole('button', { name: 'Проверить чтение', exact: true }).click()
    await demo.getByText('Ты пересказал историю и ответил на оба вопроса. Готово!').waitFor()
    assert.match(await demo.textContent('#assignmentStatus'), /Проверено/)
    await app.close()
    app = await _electron.launch({
      args: ['--user-data-dir=' + profile, '.'],
      env: { ...process.env, KLODIK_PLAN_DEMO: '1', KLODIK_PLAN_SYNC: '', OPENAI_API_KEY: '', KLODIK_MOCK: '' }
    })
    const restored = await app.firstWindow()
    restored.setDefaultTimeout(7000)
    await restored.waitForSelector('#planButton')
    await restored.click('#planButton')
    assert.equal(await restored.getByText('Проверено. Можно переходить к следующему заданию.', { exact: true }).count(), 2)
    assert.deepEqual(errors, [])
    console.log('Plan UI checks passed')
    if (artifacts) console.log('Screenshots saved to ' + artifacts)
  } finally {
    await app?.close()
    await fs.rm(profile, { recursive: true, force: true })
  }
}
testPlan().catch(error => { console.error(error); process.exitCode = 1 })
