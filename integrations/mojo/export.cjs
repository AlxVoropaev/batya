const { createHash } = require('node:crypto')
const { normalizeWeek } = require('./import.cjs')
const { execFileSync } = require('node:child_process')
const path = require('node:path')

function parse(input) {
  try {
    return JSON.parse(execFileSync(process.env.KLODIK_HTML_PYTHON || 'python3', ['-I', '-B', path.join(__dirname, 'parse-html.py')], { input, encoding: 'utf8', maxBuffer: 8_000_000, timeout: 5000 }))
  } catch {
    throw Error('Для HTML нужен Python 3 и корректная локальная страница. Можно вставить таблицу в TSV.')
  }
}

const hash = value => createHash('sha256').update(value).digest('hex').slice(0, 32)
const hidden = new Set(['script', 'style', 'iframe', 'object', 'embed', 'template', 'noscript'])
const attrs = node => Object.fromEntries((node.attrs || []).map(item => [item.name, item.value]))
const classes = node => (attrs(node).class || '').split(/\s+/)
const clean = value => String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/\s+/g, ' ').trim()

function walk(node, predicate, result = [], depth = 0) {
  if (depth > 200) throw Error('Слишком сложная HTML-страница')
  if (hidden.has(node.tagName) || attrs(node).hidden !== undefined || attrs(node)['aria-hidden'] === 'true') return result
  if (predicate(node)) result.push(node)
  for (const child of node.childNodes || []) walk(child, predicate, result, depth + 1)
  return result
}
function text(node) {
  return clean(walk(node, item => item.nodeName === '#text').map(item => item.value).join(' '))
}
function date(value) {
  const iso = String(value).match(/(?:^|[^\d])(\d{4}-\d{2}-\d{2})(?:[^\d]|$)/)?.[1]
  const parts = !iso && String(value).match(/(?:^|[^\d])(\d{2})\.(\d{2})\.(\d{4})(?:[^\d]|$)/)
  const day = iso || (parts && `${parts[3]}-${parts[2]}-${parts[1]}`)
  return day && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day ? day : null
}
function sourceId(day, subject, position, supplied) {
  return 'entry_' + hash(JSON.stringify(supplied ? ['source', supplied] : [day, subject, position]))
}

// Links are optional. Drop signed/session URLs completely, including query and
// fragment values. Never follow a link or load any resource from the input.
function safeFile(href, baseUrl) {
  try {
    const url = baseUrl ? new URL(href, baseUrl) : new URL(href)
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return null
    const pathname = decodeURIComponent(url.pathname)
    if (!/\.(pdf|jpg|jpeg|png|webp|txt|docx|xlsx)$/i.test(pathname) ||
        pathname.split('/').some(part => part.length > 64 || /^(token|oauth|auth|login|session|signature|secret|key|password|access)$/i.test(part))) return null
    return url.href
  } catch { return null }
}
function files(node, baseUrl) {
  const result = []
  let omitted = 0
  for (const link of walk(node, item => item.tagName === 'a')) {
    const url = safeFile(attrs(link).href, baseUrl)
    if (!url) { omitted += 1; continue }
    if (!result.some(item => item.url === url)) result.push({ id: 'file_' + hash(url), name: text(link).slice(0, 200) || 'Вложение', url })
  }
  return { attachments: result, omitted }
}

const headerNames = {
  date: ['дата', 'дата урока', 'date'],
  subject: ['предмет', 'урок', 'subject'],
  task: ['домашнее задание', 'домашняя работа', 'дз', 'д/з', 'задание', 'homework', 'task']
}
function columns(headers, supplied = {}) {
  const chosen = {}
  for (const key of ['subject', 'task', 'date']) {
    if (supplied[key] !== undefined) {
      if (!Number.isInteger(supplied[key]) || supplied[key] < 0 || supplied[key] >= headers.length) throw Error('Неверный номер колонки')
      chosen[key] = supplied[key]
      continue
    }
    const found = headers.flatMap((name, i) => headerNames[key].includes(clean(name).toLowerCase()) ? [i] : [])
    if (found.length > 1 || (key !== 'date' && found.length !== 1)) throw Error('Укажи колонки subject и task явно после inspect')
    if (found.length) chosen[key] = found[0]
  }
  if (new Set(Object.values(chosen)).size !== Object.values(chosen).length) throw Error('Колонки должны различаться')
  return chosen
}

function inspectSource(input, { format = 'html' } = {}) {
  if (typeof input !== 'string' || Buffer.byteLength(input) > 2_000_000) throw Error('Страница слишком большая')
  if (format === 'tsv') {
    const lines = input.replace(/\r\n?/g, '\n').trim().split('\n').map(line => line.split('\t').map(clean))
    if (lines.length < 2 || lines.length > 1001) throw Error('Нужны заголовки и строки таблицы')
    return { kind: 'table', tables: [{ index: 0, headers: lines[0], rowCount: lines.length - 1 }], days: [] }
  }
  if (format !== 'html') throw Error('Формат должен быть html или tsv')
  const tree = parse(input)
  const days = walk(tree, item => classes(item).includes('diary_day'))
  if (days.length) return {
    kind: 'diary', tables: [],
    days: days.map((node, index) => {
      const heading = walk(node, item => /^h[1-6]$/.test(item.tagName) || item.tagName === 'time')[0]
      return { index, date: date(attrs(node)['data-date'] || attrs(node)['data-day'] || (heading ? text(heading) : '')), rowCount: walk(node, item => classes(item).includes('diary_row-content')).length }
    })
  }
  const tables = walk(tree, item => item.tagName === 'table')
  return {
    kind: 'table', days: [],
    tables: tables.map((table, index) => {
      const rows = tableRows(table)
      return { index, headers: rows[0]?.map(text) || [], rowCount: Math.max(0, rows.length - 1) }
    })
  }
}
function tableRows(table) {
  return walk(table, item => item.tagName === 'tr').map(row => (row.childNodes || []).filter(cell => ['th', 'td'].includes(cell.tagName))).filter(cells => cells.length)
}

function exportSelection(input, options) {
  const { childId, weekStart, day: selectedDay, dayDates = [], tableIndex, baseUrl, format = 'html', select, columns: mapping = {} } = options || {}
  const inspection = inspectSource(input, { format })
  const rows = []
  if (selectedDay && date(selectedDay) !== selectedDay) throw Error('Неверная выбранная дата')
  if (!Array.isArray(dayDates) || dayDates.some(value => date(value) !== value)) throw Error('Неверные даты дней')
  if (baseUrl && safeFile(new URL('example.pdf', baseUrl).href) === null) throw Error('Неверный базовый адрес')
  if (inspection.kind === 'diary') {
    const tree = parse(input)
    const days = walk(tree, item => classes(item).includes('diary_day'))
    for (let i = 0; i < days.length; i++) {
      const lessonDate = dayDates[i] || inspection.days[i].date || (days.length === 1 ? selectedDay : null)
      if (!lessonDate) throw Error('Укажи даты блоков через dayDates после inspect')
      if (selectedDay && selectedDay !== lessonDate) continue
      const lessons = walk(days[i], item => classes(item).includes('diary_row-content'))
      for (let j = 0; j < lessons.length; j++) {
        const subject = walk(lessons[j], item => classes(item).includes('diary_subject'))[0]
        const task = walk(lessons[j], item => classes(item).includes('diary_task'))[0]
        if (!subject || !task) throw Error('Не найдены предмет и домашняя работа в строке дневника')
        rows.push({ lessonDate, subject: text(subject), task: text(task), supplied: attrs(lessons[j])['data-id'], position: j, ...files(task, baseUrl) })
      }
    }
  } else {
    if (!inspection.tables.length) throw Error('Таблица не найдена. Скопируй таблицу как TSV или выбери файл дневника')
    if (tableIndex === undefined && inspection.tables.length !== 1) throw Error('Выбери tableIndex после inspect')
    const index = tableIndex ?? 0
    if (!Number.isInteger(index) || !inspection.tables[index]) throw Error('Неверный номер таблицы')
    let cells
    if (format === 'tsv') cells = input.replace(/\r\n?/g, '\n').trim().split('\n').map(line => line.split('\t').map(clean))
    else {
      cells = tableRows(walk(parse(input), item => item.tagName === 'table')[index])
    }
    const col = columns(inspection.tables[index].headers, mapping)
    const value = cell => typeof cell === 'string' ? cell : text(cell)
    for (let i = 1; i < cells.length; i++) {
      if (!cells[i][col.subject] || !cells[i][col.task]) throw Error('Строка не совпала с выбранными колонками')
      const lessonDate = col.date === undefined ? selectedDay : date(value(cells[i][col.date]))
      if (!lessonDate) throw Error('Укажи day или колонку полной даты')
      if (selectedDay && selectedDay !== lessonDate) continue
      rows.push({ lessonDate, subject: value(cells[i][col.subject]), task: value(cells[i][col.task]), position: i, attachments: [], omitted: 0,
        ...(format === 'html' ? files(cells[i][col.task], baseUrl) : {}) })
    }
  }
  if (select && (!Array.isArray(select) || select.some(i => !Number.isInteger(i) || i < 1 || i > rows.length))) throw Error('Неверный выбор строк')
  const selected = rows.filter((_, i) => !select || select.includes(i + 1)).filter(row => row.task && !['—', '-', 'нет', 'не задано'].includes(row.task.toLowerCase()))
  const occurrences = new Map()
  const identified = rows.map(row => {
    const key = row.lessonDate + '\0' + row.subject
    const occurrence = (occurrences.get(key) || 0) + 1
    occurrences.set(key, occurrence)
    return { row, id: sourceId(row.lessonDate, row.subject, occurrence, row.supplied) }
  })
  let omittedDisplayedLinks = 0
  const assignments = selected.map(row => ({
    sourceId: identified.find(item => item.row === row).id, subject: row.subject,
    lessonDate: row.lessonDate, title: row.subject.slice(0, 160),
    text: row.task.replace(/https?:\/\/[^\s<>]+/g, url => {
      const safe = safeFile(url)
      if (!safe) omittedDisplayedLinks += 1
      return safe || '[ссылка пропущена]'
    }),
    dueAt: null, cancelled: false, attachments: row.attachments,
    teacherSubmission: { status: 'unknown', submittedAt: null }
  }))
  const result = { childId, weekStart, assignments }
  normalizeWeek(result)
  return { week: result, omittedLinks: omittedDisplayedLinks + selected.reduce((sum, row) => sum + row.omitted, 0) }
}

module.exports = { inspectSource, exportSelection, safeFile }
