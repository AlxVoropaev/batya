const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { normalizeWeek, prepareWeek, createImporter, stableId } = require('../integrations/mojo/import.cjs')
const { openStore } = require('../service/store.cjs')
const fixture = require('../integrations/mojo/fixtures/week.json')
const week = () => structuredClone(fixture)

function local(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'klodik-mojo-test-'))
  const database = path.join(dir, 'plan.sqlite')
  const stateFile = path.join(dir, 'import.json')
  const store = openStore(database, { deviceId: 'demo-device', childId: 'demo-child' })
  t.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }) })
  return { dir, database, stateFile, store }
}

test('Mojo normalization keeps lesson, deadline, submission and attachments independent', () => {
  const entries = normalizeWeek(week()).entries
  assert.equal(entries.length, 2)
  assert.equal(entries[0].assignment.dueAt, null)
  assert.equal(entries[0].metadata.lessonDate, '2001-02-05')
  assert.deepEqual(entries[0].metadata.teacherSubmission, { status: 'unknown', submittedAt: null })
  assert.equal(entries[0].metadata.attachments[0].name, 'Тренировка.pdf')
  assert.equal(entries[0].assignment.source, 'mojo')
  assert.match(entries[0].assignment.id, /^mojo_[a-f0-9]{40}$/)
  assert.notEqual(stableId('another-child', 'math-2001-02-05'), entries[0].assignment.id)
})

test('Mojo revisions track content and cancellation without resetting a teacher-only change', () => {
  let state = prepareWeek(week()).entries
  assert.deepEqual(prepareWeek(week(), state).entries, state)
  const changed = week()
  changed.assignments[0].attachments[0].url = 'https://school.example/practice-v2.pdf'
  state = prepareWeek(changed, state).entries
  assert.equal(state[0].assignment.version, 2)
  changed.assignments[0].dueAt = '2001-02-08T06:00:00Z'
  state = prepareWeek(changed, state).entries
  assert.equal(state[0].assignment.version, 3)
  changed.assignments[0].teacherSubmission = { status: 'submitted', submittedAt: '2001-02-08T05:00:00Z' }
  state = prepareWeek(changed, state).entries
  assert.equal(state[0].assignment.version, 3)
  assert.equal(state[0].metadata.teacherSubmission.status, 'submitted')
  changed.assignments[0].cancelled = true
  assert.equal(prepareWeek(changed, state).entries[0].assignment.version, 4)
  const partial = { ...changed, assignments: [changed.assignments[1]] }
  assert.equal(prepareWeek(partial, state).entries.length, 2)
})

test('Mojo rejects ambiguous IDs, invalid calendar days, other weeks and unsafe URLs', () => {
  for (const edit of [
    raw => raw.assignments.push(raw.assignments[0]),
    raw => { raw.assignments[0].lessonDate = '2001-02-29' },
    raw => { raw.assignments[0].lessonDate = '2001-02-12' },
    raw => { raw.assignments[0].attachments[0].url = 'http://school.example/file.pdf' },
    raw => { raw.assignments[0].attachments[0].url = 'https://user:password@school.example/file.pdf' },
    raw => { raw.assignments[0].attachments[0].url = 'https://school.example/file.pdf?token=fixture-only' },
    raw => { raw.assignments[0].cookie = 'not-allowed' },
    raw => { raw.assignments[0].teacherSubmission = { status: 'unknown', submittedAt: '2001-02-06T00:00:00Z' } },
    raw => { raw.childId = '../invalid' }
  ]) {
    const raw = week()
    edit(raw)
    assert.throws(() => normalizeWeek(raw))
  }
})

test('Mojo import into SQLite is repeatable and stays outside the cloud outbox', t => {
  const { store, stateFile } = local(t)
  const importer = createImporter({ store, stateFile, childId: 'demo-child' })
  assert.deepEqual(importer.importWeek(week()), { imported: 2, active: 2 })
  const id = stableId('demo-child', 'math-2001-02-05')
  const result = store.recordAttempt({ assignmentId: id, version: 1, outcome: 'passed', attemptId: 'demo-attempt' })
  importer.importWeek(week())
  assert.equal(store.listAssignments().length, 2)
  assert.equal(store.getAssignment(id).version, 1)
  assert.deepEqual(store.getProgress(id), result)
  assert.deepEqual(store.pending(), [])
  const changed = week()
  changed.assignments[0].teacherSubmission = { status: 'submitted', submittedAt: '2001-02-06T09:00:00Z' }
  importer.importWeek(changed)
  assert.deepEqual(store.getProgress(id), result)
  changed.assignments[0].text = 'Новая версия вымышленного задания.'
  importer.importWeek(changed)
  assert.equal(store.getAssignment(id).version, 2)
  assert.notEqual(store.getProgress(id)?.outcome, 'passed')
  assert.equal(importer.metadata()[0].metadata.teacherSubmission.status, 'submitted')
  assert.throws(() => importer.importWeek({ ...changed, childId: 'other' }))
})

test('Mojo journal replays a partially applied week after interruption', t => {
  const { store, stateFile } = local(t)
  let calls = 0
  const unreliable = { applyAssignment(value) {
    calls += 1
    if (calls === 2) throw Error('Simulated stop')
    return store.applyAssignment(value)
  } }
  const importer = createImporter({ store: unreliable, stateFile, childId: 'demo-child' })
  assert.throws(() => importer.importWeek(week()), /Simulated stop/)
  assert.equal(store.listAssignments().length, 1)
  const recovered = createImporter({ store, stateFile, childId: 'demo-child' })
  assert.equal(store.listAssignments().length, 2)
  assert.equal(recovered.metadata().length, 2)
  assert.equal(JSON.parse(fs.readFileSync(stateFile, 'utf8')).pending, null)
  recovered.importWeek(week())
  assert.deepEqual(store.listAssignments().map(item => item.version), [1, 1])
})

test('Mojo CLI accepts a local file and reports counts without task contents', t => {
  const { database, stateFile } = local(t)
  const run = spawnSync(process.execPath, [
    'integrations/mojo/cli.cjs', 'integrations/mojo/fixtures/week.json', database, stateFile, 'demo-device', 'demo-child'
  ], { cwd: path.join(__dirname, '..'), encoding: 'utf8' })
  assert.equal(run.status, 0, run.stderr)
  assert.match(run.stdout, /Заданий обработано: 2 Активных: 2/)
  assert.doesNotMatch(run.stdout + run.stderr, /Сложение|school\.example|дробей/)
})
