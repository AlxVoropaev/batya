const fs = require('node:fs')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')

const { assignment } = require('../../service/model.cjs')
const MAX_FILE_BYTES = 1_000_000
const has = (value, key) => Object.hasOwn(value, key)

function object(value, keys, label) {
  if (!value || Array.isArray(value) || typeof value !== 'object' ||
      Object.keys(value).some(key => !keys.includes(key))) throw Error('Некорректное поле ' + label)
  return value
}
function string(value, limit, label) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit || value.includes('\0')) {
    throw Error('Некорректное поле ' + label)
  }
  return value.trim()
}
function identifier(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(value)) throw Error('Некорректный идентификатор')
  return value
}
function day(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      Number.isNaN(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) {
    throw Error('Некорректная дата урока')
  }
  return value
}
function utc(value) {
  if (value === null) return null
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value) ||
      Number.isNaN(Date.parse(value))) throw Error('Некорректный срок')
  const result = new Date(value).toISOString()
  if (result !== value && result !== value.replace('Z', '.000Z')) throw Error('Некорректный срок')
  return result
}
function hash(value) { return createHash('sha256').update(JSON.stringify(value)).digest('hex') }
function stableId(childId, sourceId) { return 'mojo_' + hash([identifier(childId), identifier(sourceId)]).slice(0, 40) }

function attachment(value) {
  object(value, ['id', 'name', 'url'], 'вложения')
  const name = string(value.name, 200, 'имя вложения')
  const url = new URL(string(value.url, 2000, 'адрес вложения'))
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw Error('Некорректный адрес вложения')
  return { id: identifier(value.id), name, url: url.href }
}

function normalizeWeek(raw) {
  object(raw, ['childId', 'weekStart', 'assignments'], 'импорта')
  const childId = identifier(raw.childId)
  const weekStart = day(raw.weekStart)
  if (new Date(weekStart).getUTCDay() !== 1) throw Error('Неделя должна начинаться в понедельник')
  if (!Array.isArray(raw.assignments) || raw.assignments.length > 100) throw Error('Некорректный список заданий')
  const ids = new Set()
  const entries = raw.assignments.map(value => {
    object(value, ['sourceId', 'subject', 'lessonDate', 'title', 'text', 'dueAt', 'cancelled', 'attachments', 'teacherSubmission'], 'задания')
    const sourceId = identifier(value.sourceId)
    if (ids.has(sourceId)) throw Error('Повтор идентификатора задания')
    ids.add(sourceId)
    const lessonDate = day(value.lessonDate)
    const offset = (Date.parse(lessonDate) - Date.parse(weekStart)) / 86400000
    if (offset < 0 || offset > 6) throw Error('Дата урока вне выбранной недели')
    if (typeof value.cancelled !== 'boolean') throw Error('Некорректная отмена задания')
    const attachments = value.attachments ?? []
    if (!Array.isArray(attachments) || attachments.length > 20) throw Error('Некорректные вложения')
    const files = attachments.map(attachment).sort((a, b) => a.id.localeCompare(b.id))
    if (new Set(files.map(item => item.id)).size !== files.length) throw Error('Повтор идентификатора вложения')
    const submitted = value.teacherSubmission ?? { status: 'unknown', submittedAt: null }
    object(submitted, ['status', 'submittedAt'], 'сдачи учителю')
    if (!['unknown', 'not_submitted', 'submitted', 'returned'].includes(submitted.status)) throw Error('Некорректный статус сдачи')
    const submittedAt = utc(submitted.submittedAt)
    if (['unknown', 'not_submitted'].includes(submitted.status) && submittedAt !== null) throw Error('Некорректная дата сдачи')
    const payload = {
      id: stableId(childId, sourceId), childId, source: 'mojo', version: 1,
      title: string(value.title, 160, 'название'), text: string(value.text, 8000, 'текст'),
      dueAt: has(value, 'dueAt') ? utc(value.dueAt) : null, cancelled: value.cancelled
    }
    assignment(payload)
    const metadata = {
      sourceId, subject: string(value.subject, 100, 'предмет'), lessonDate, attachments: files,
      teacherSubmission: { status: submitted.status, submittedAt }
    }
    return { assignment: payload, metadata }
  })
  return { childId, weekStart, entries }
}

function content(entry) {
  const { version, ...body } = entry.assignment
  const { teacherSubmission, ...metadata } = entry.metadata
  return JSON.stringify({ body, metadata })
}

function prepareWeek(raw, previous = []) {
  const normalized = normalizeWeek(raw)
  const known = new Map(previous.map(entry => [entry.assignment.id, entry]))
  const planned = normalized.entries.map(entry => {
    const old = known.get(entry.assignment.id)
    const version = old ? old.assignment.version + (content(entry) !== content(old) ? 1 : 0) : 1
    const result = { ...entry, assignment: assignment({ ...entry.assignment, version }) }
    known.set(result.assignment.id, result)
    return result
  })
  return { entries: [...known.values()], planned }
}

function readJson(file) {
  const data = fs.readFileSync(file)
  if (data.length > MAX_FILE_BYTES) throw Error('Файл импорта слишком большой')
  return JSON.parse(data.toString('utf8'))
}

function writeJson(file, value) {
  const temp = file + '.' + randomUUID() + '.tmp'
  let fd
  try {
    fd = fs.openSync(temp, 'wx', 0o600)
    fs.writeFileSync(fd, JSON.stringify(value))
    fs.fsyncSync(fd)
    fs.closeSync(fd)
    fd = undefined
    fs.renameSync(temp, file)
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
    fs.rmSync(temp, { force: true })
  }
}

// One importer owns this state file. Persist the plan before changing SQLite so a
// restart can replay the same versions after a partial import.
function createImporter({ store, stateFile, childId }) {
  identifier(childId)
  if (!store || typeof store.applyAssignment !== 'function') throw Error('Нужна локальная база заданий')
  fs.mkdirSync(path.dirname(stateFile), { recursive: true, mode: 0o700 })
  let state = fs.existsSync(stateFile) ? readJson(stateFile) : { schema: 1, childId, entries: [], pending: null }
  if (state.schema !== 1 || state.childId !== childId || !Array.isArray(state.entries) ||
      !(state.pending === null || Array.isArray(state.pending))) throw Error('Некорректное состояние импорта')
  function recover() {
    if (state.pending === null) return
    for (const entry of state.pending) {
      if (entry.assignment.childId !== childId || entry.assignment.source !== 'mojo' || !entry.assignment.id.startsWith('mojo_')) {
        throw Error('Некорректная привязка импорта')
      }
      store.applyAssignment(assignment(entry.assignment))
    }
    state = { ...state, entries: state.pending, pending: null }
    writeJson(stateFile, state)
  }
  recover()
  return {
    importWeek(raw) {
      if (raw?.childId !== childId) throw Error('Импорт для другого профиля')
      recover()
      const { entries, planned } = prepareWeek(raw, state.entries)
      state = { ...state, pending: entries }
      writeJson(stateFile, state)
      recover()
      return { imported: planned.length, active: planned.filter(entry => !entry.assignment.cancelled).length }
    },
    metadata() { return structuredClone(state.entries) }
  }
}

module.exports = { normalizeWeek, prepareWeek, createImporter, readJson, stableId }
