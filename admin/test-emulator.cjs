const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { _electron } = require('playwright')
const { createEmulatorClient } = require('../sync/client.cjs')

async function run() {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'klodik-admin-emulator-'))
  const title = 'Чтение ' + randomUUID().slice(0, 8)
  const service = createEmulatorClient({ familyId: 'demo-family' })
  let app
  try {
    const executablePath = process.env.KLODIK_ADMIN_EXECUTABLE
    app = await _electron.launch({
      executablePath,
      args: executablePath ? [] : [path.join(__dirname, 'emulator-test-main.cjs')],
      env: { ...process.env, HOME: profile, KLODIK_CLOUD_PROJECT: '', KLODIK_ADMIN_TEST_PROFILE: profile }
    })
    if (executablePath) {
      assert.equal(await app.evaluate(({ app }) => app.isPackaged), true)
      assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), path.join(profile, 'Library/Application Support/klodik-admin-local'))
    }
    const page = await app.firstWindow()
    page.setDefaultTimeout(10000)
    await page.fill('#email', 'demo-parent@example.test')
    await page.fill('#password', 'FamilyTest2027!')
    await page.click('#loginForm button[type=submit]')
    await page.waitForSelector('#workspace:visible')
    await page.click('#newAssignment')
    await page.selectOption('#kind', 'reading')
    await page.fill('#title', title)
    await page.fill('#text', 'Лена открыла окно и услышала птиц. Она выключила музыку, чтобы лучше слышать их пение.')
    await page.fill('#questionOne', 'Почему Лена выключила музыку?')
    await page.fill('#questionTwo', 'Что она услышала?')
    await page.click('#assignmentForm button[type=submit]')
    await page.waitForSelector('#editor:not([open])', { state: 'attached' })
    const card = page.locator('.assignment').filter({ hasText: title })
    await card.getByText('Отправлено', { exact: true }).waitFor()
    const id = await card.getAttribute('data-id')
    await service.signIn('demo-device@example.test', 'FamilyTest2027!')
    await service.publishProgress({ assignmentId: id, childId: 'demo-child', deviceId: 'demo-laptop', version: 1, attemptNo: 0, outcome: 'received' })
    await card.getByText('Получено', { exact: true }).waitFor()
    await service.publishProgress({ assignmentId: id, childId: 'demo-child', deviceId: 'demo-laptop', version: 1, attemptNo: 1, outcome: 'passed' })
    await card.getByText('Проверено', { exact: true }).waitFor()
    await card.getByText('Проверка пройдена · попытка 1', { exact: true }).waitFor()
    await card.getByRole('button', { name: 'Изменить', exact: true }).click()
    assert.equal(await page.inputValue('#questionOne'), 'Почему Лена выключила музыку?')
    await page.fill('#questionTwo', 'Когда Лена услышала птиц?')
    await page.click('#assignmentForm button[type=submit]')
    await card.getByText('Версия 2', { exact: true }).waitFor()
    await card.getByText('Отправлено', { exact: true }).waitFor()
    assert.equal(await card.locator('.result').count(), 0)
    await card.getByRole('button', { name: 'Отменить задание', exact: true }).click()
    await page.click('#confirmCancel')
    await card.getByText('Отменено', { exact: true }).waitFor()
    await card.getByText('Версия 3', { exact: true }).waitFor()
    console.log('Admin emulator checks passed')
  } finally {
    await service.close()
    await app?.close()
    await fs.rm(profile, { recursive: true, force: true })
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
