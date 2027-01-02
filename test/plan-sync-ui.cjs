// Alternate actual Electron processes. Neither desktop has to stay online
// while the other one is working. A real project requires an explicit CLI option.
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { randomUUID } = require('node:crypto')
const { setTimeout: delay } = require('node:timers/promises')
const { DatabaseSync } = require('node:sqlite')
const { _electron } = require('playwright')
const { exercise } = require('../service/demo.cjs')

async function until(predicate, message) {
  const end = Date.now() + 35000
  while (Date.now() < end) {
    if (await predicate()) return
    await delay(150)
  }
  throw Error(message)
}

async function run() {
  const project = process.argv[2] === '--cloud' && process.argv[3]
  if (process.argv.length !== 2 && (!project || process.argv.length !== 4)) throw Error('Expected --cloud PROJECT_ID')
  const cloud = project ? require('../sync/cloud.cjs').readIdentity('parent', project) : null
  const demo = cloud || (await import('../firebase/scripts/seed.mjs')).demo
  const { createEmulatorClient, createCloudClient } = require('../sync/client.cjs')
  console.log('Testing', project || 'local emulators')
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'klodik-two-homes-'))
  const title = exercise.title + ' ' + randomUUID().slice(0, 8)
  const story = 'Чтение у реки ' + randomUUID().slice(0, 8)
  const artifacts = process.env.KLODIK_UI_ARTIFACTS
  if (artifacts) await fs.mkdir(artifacts, { recursive: true })
  const env = { ...process.env, OPENAI_API_KEY: '', KLODIK_MOCK: '', KLODIK_CLOUD_PROJECT: project || '' }
  const errors = []
  const marker = 'private-answer-' + randomUUID()
  let logs = ''
  let app
  async function launch(args, flags) {
    app = await _electron.launch({ args, env: { ...env, ...flags } })
    for (const stream of [app.process().stdout, app.process().stderr]) {
      stream?.on('data', chunk => { logs += chunk })
    }
    const page = await app.firstWindow()
    page.on('pageerror', err => errors.push(err.message))
    page.setDefaultTimeout(35000)
    return page
  }
  async function parent() {
    const page = await launch([path.resolve('admin/emulator-test-main.cjs')], {
      KLODIK_ADMIN_TEST_PROFILE: path.join(root, 'admin')
    })
    if (cloud) {
      await page.getByText('Firebase · ' + project).waitFor()
    } else {
      await page.fill('#email', demo.parentEmail)
      await page.fill('#password', demo.password)
    }
    await page.click('#loginForm button[type=submit]')
    await page.waitForSelector('#workspace:visible')
    return page
  }
  try {
    const admin = await parent()
    await admin.click('#newAssignment')
    await admin.fill('#title', title)
    await admin.fill('#text', exercise.text)
    await admin.click('#assignmentForm button[type=submit]')
    const card = admin.locator('.assignment').filter({ hasText: title })
    await card.getByText('Отправлено', { exact: true }).waitFor()
    const id = await card.getAttribute('data-id')
    await admin.click('#newAssignment')
    await admin.selectOption('#kind', 'reading')
    await admin.click('#demoTask')
    await admin.fill('#title', story)
    await admin.click('#assignmentForm button[type=submit]')
    const readingCard = admin.locator('.assignment').filter({ hasText: story })
    await readingCard.getByText('Отправлено', { exact: true }).waitFor()
    const readingId = await readingCard.getAttribute('data-id')
    console.log('Both assignments sent. Closing admin.')
    await app.close()

    const child = await launch(['--user-data-dir=' + root, '.'], { KLODIK_PLAN_DEMO: '1', KLODIK_PLAN_SYNC: '1' })
    await child.click('#planButton')
    const row = child.locator('#planList button').filter({ hasText: title })
    await until(async () => {
      await child.click('#refreshPlan')
      return row.isVisible()
    }, 'The child did not receive the assignment')
    await row.click()
    await child.fill('#question', '18 км ' + marker)
    await child.click('#send')
    await child.getByText(/Представь путь как две равные части/).waitFor()
    await child.fill('#question', '18 разделить на 2, осталось 9 км.')
    await child.click('#send')
    await child.getByText(/Верно! Обе половины пути равны/).waitFor()
    await child.click('#planButton')
    await child.locator('#planList button').filter({ hasText: story }).click()
    await child.fill('#readingRetelling', 'Ребята хотели перейти реку, но из-за ливня вернулись домой и нарисовали её.')
    await child.fill('#readingAnswer1', 'Деревянный мост.')
    await child.fill('#readingAnswer2', 'Начался сильный дождь.')
    if (artifacts) await child.screenshot({ path: path.join(artifacts, 'reading.png'), scale: 'css' })
    await child.getByRole('button', { name: 'Проверить чтение', exact: true }).click()
    await child.getByText(/Ты пересказал историю и ответил на оба вопроса/).waitFor()
    // Close only after the service observed Firestore acknowledgement.
    const file = cloud ? path.join(require('../sync/cloud.cjs').planDirectory(cloud), 'cloud.sqlite')
      : path.join(root, 'plan-sync-demo', 'emulator.sqlite')
    const db = new DatabaseSync(file, { readOnly: true })
    try {
      db.exec('PRAGMA busy_timeout=5000')
      await until(() => !db.prepare('SELECT 1 FROM outbox LIMIT 1').get(), 'Unconfirmed progress')
    } finally { db.close() }
    // Independent read-only observer. Check actual documents and both profiles
    // before closing the child. No second desktop process is running here.
    const observer = cloud ? createCloudClient(cloud) : createEmulatorClient({ familyId: demo.familyId })
    try {
      await observer.signIn(cloud ? cloud.email : demo.parentEmail, demo.password)
      await until(async () => (await observer.listScreenTime(demo.childId)).length >= 14, 'Missing screen time')
      const progress = await observer.listProgress()
      const reports = progress.filter(r => r.assignmentId === id)
      const readingReports = progress.filter(r => r.assignmentId === readingId)
      assert.deepEqual(readingReports.map(r => r.outcome).sort(), ['passed', 'received'])
      assert.ok([...reports, ...readingReports].every(r => r.deviceId === demo.deviceId && r.childId === demo.childId))
      assert.deepEqual(reports.map(r => r.outcome).sort(), ['passed', 'received', 'retry'])
      assert.equal(JSON.stringify(reports).includes(marker), false)
      console.log('Verified server reports for mathematics and reading:', [reports, readingReports].map(rows => rows.map(r => [r.attemptNo, r.outcome])))
    } finally { await observer.close() }
    await app.close()

    const later = await parent()
    const result = later.locator('.assignment').filter({ hasText: title })
    await result.getByText('Проверка пройдена · попытка 2', { exact: true }).waitFor()
    await later.locator('.assignment').filter({ hasText: story }).getByText('Проверка пройдена · попытка 1', { exact: true }).waitFor()
    assert.equal(await result.count(), 1)
    assert.equal((await result.textContent()).includes('осталось 9 км'), false)
    await later.locator('#screenRows .screen-total .screen-today').getByText('0:25').waitFor()
    await later.locator('#screenRows .screen-total .screen-week').getByText('Есть пропуски').waitFor()
    assert.equal(logs.includes(marker), false)
    if (cloud) assert.equal(logs.includes(cloud.password), false)
    if (artifacts) await later.screenshot({ path: path.join(artifacts, 'admin.png'), fullPage: true, scale: 'css' })
    assert.deepEqual(errors, [])
    console.log('Two homes passed: parent closed → retry → passed → child closed → parent sees attempt 2')
  } finally {
    await app?.close()
    await fs.rm(root, { force: true, recursive: true })
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
