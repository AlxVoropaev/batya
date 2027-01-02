const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { inspectSource, exportSelection, safeFile } = require('./export.cjs')
const { openStore } = require('../../service/store.cjs')
const html = fs.readFileSync(path.join(__dirname, 'fixtures/diary.html'), 'utf8')
const options = { childId: 'demo-child', weekStart: '2001-02-05' }

test('saved diary parses inertly and exports selected days without secret URLs or hidden content', () => {
  const inspect = inspectSource(html)
  assert.equal(inspect.kind, 'diary')
  assert.deepEqual(inspect.days.map(item => item.date), ['2001-02-05', '2001-02-06'])
  const { week, omittedLinks } = exportSelection(html, options)
  assert.equal(week.assignments.length, 2)
  assert.equal(omittedLinks, 1)
  assert.equal(week.assignments[0].dueAt, null)
  assert.equal(week.assignments[0].teacherSubmission.status, 'unknown')
  assert.deepEqual(week.assignments[0].attachments.map(item => item.url), ['https://school.example/practice.pdf'])
  assert.doesNotMatch(JSON.stringify(week), /fixture-secret|fixture-session|invalid\.example|fetch\(/)
  const chosen = exportSelection(html, { ...options, day: '2001-02-06' }).week
  assert.equal(chosen.assignments.length, 1)
  assert.equal(chosen.assignments[0].subject, 'Чтение')
})

test('table mapping and day selection must be explicit when ambiguous', () => {
  const input = '<table><tr><th>Название</th><th>Работа</th></tr><tr><td>Математика</td><td>Вычисли 2 + 3</td></tr></table>'
  assert.throws(() => exportSelection(input, { ...options, day: '2001-02-05' }), /колонки/)
  assert.throws(() => exportSelection(input, { ...options, columns: { subject: 0, task: 1 } }), /day/)
  const result = exportSelection(input, { ...options, day: '2001-02-05', columns: { subject: 0, task: 1 } })
  assert.equal(result.week.assignments[0].text, 'Вычисли 2 + 3')
  assert.throws(() => exportSelection(input + input, { ...options, day: '2001-02-05' }), /tableIndex/)
  assert.equal(exportSelection(input + input, { ...options, day: '2001-02-05', tableIndex: 1, columns: { subject: 0, task: 1 } }).week.assignments.length, 1)
})

test('pasted TSV is parsed locally and supports row selection and full date column', () => {
  const input = 'Дата\tПредмет\tДомашняя работа\n05.02.2001\tМатематика\tСложи 2 и 3\n06.02.2001\tЧтение\tПрочитай рассказ'
  assert.equal(inspectSource(input, { format: 'tsv' }).tables[0].rowCount, 2)
  const result = exportSelection(input, { ...options, format: 'tsv', select: [2] })
  assert.equal(result.week.assignments.length, 1)
  assert.equal(result.week.assignments[0].lessonDate, '2001-02-06')
  assert.equal(result.week.assignments[0].subject, 'Чтение')
  assert.throws(() => exportSelection(input, { ...options, format: 'tsv', select: [3] }), /выбор/)
})

test('missing dates are unresolved until adult assigns dates to diary blocks', () => {
  const missing = html.replaceAll('data-date="2001-02-05"', '').replaceAll('data-date="2001-02-06"', '').replace(/<h2>.*?<\/h2>/g, '')
  assert.throws(() => exportSelection(missing, options), /dayDates/)
  const explicit = exportSelection(missing, { ...options, dayDates: ['2001-02-05', '2001-02-06'] })
  assert.equal(explicit.week.assignments.length, 2)
})

test('query secrets, credentials and executable URLs never enter attachment metadata', () => {
  for (const href of ['javascript:alert(1)', 'https://user:pass@school.example/file.pdf', 'https://school.example/file.pdf?signature=secret', 'https://school.example/file.pdf#secret', 'https://school.example/token/secret/file.pdf']) assert.equal(safeFile(href), null)
  const input = 'Предмет\tДЗ\nМатематика\tФайл https://school.example/file.pdf?token=fixture-secret'
  const result = exportSelection(input, { ...options, format: 'tsv', day: '2001-02-05' })
  assert.doesNotMatch(JSON.stringify(result), /fixture-secret/)
  assert.match(result.week.assignments[0].text, /ссылка пропущена/)
})

test('CLI export and import reproduce a week in SQLite and are idempotent', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'klodik-mojo-html-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const output = path.join(directory, 'week.json')
  const database = path.join(directory, 'plan.sqlite')
  const state = path.join(directory, 'state.json')
  const run = args => spawnSync(process.execPath, args, { cwd: path.join(__dirname, '../..'), encoding: 'utf8' })
  const exported = run(['integrations/mojo/export-cli.cjs', 'export', 'integrations/mojo/fixtures/diary.html', output, '--child', 'demo-child', '--week', '2001-02-05'])
  assert.equal(exported.status, 0, exported.stderr)
  assert.match(exported.stdout, /Экспортировано заданий: 2/)
  for (let i = 0; i < 2; i++) {
    const imported = run(['integrations/mojo/cli.cjs', output, database, state, 'demo-device', 'demo-child'])
    assert.equal(imported.status, 0, imported.stderr)
  }
  const store = openStore(database, { deviceId: 'demo-device', childId: 'demo-child' })
  try {
    assert.equal(store.listAssignments().length, 2)
    assert.deepEqual(store.listAssignments().map(item => item.version), [1, 1])
    assert.deepEqual(store.pending(), [])
  } finally { store.close() }
  const secondExport = run(['integrations/mojo/export-cli.cjs', 'export', 'integrations/mojo/fixtures/diary.html', output, '--child', 'demo-child', '--week', '2001-02-05'])
  assert.equal(secondExport.status, 1)
})
