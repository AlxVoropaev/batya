const fs = require('node:fs')
const { inspectSource, exportSelection } = require('./export.cjs')

const help = `Локальный экспорт дневника в JSON
node integrations/mojo/export-cli.cjs inspect PAGE.html [--format html|tsv]
node integrations/mojo/export-cli.cjs export PAGE.html OUTPUT.json --child ID --week YYYY-MM-DD
  [--format html|tsv] [--day YYYY-MM-DD] [--day-dates YYYY-MM-DD,YYYY-MM-DD]
  [--table 0] [--columns subject=0,task=1,date=2] [--select 1,3] [--base-url https://school.example/]
Вместо входного файла можно указать - и вставить TSV через stdin.
Номера таблиц и колонок начинаются с 0, выбранных строк — с 1.
inspect показывает только даты, колонки и число строк. export создаёт новый файл.`

function main(args) {
  const [mode, input, ...rest] = args
  if (!['inspect', 'export'].includes(mode) || !input || input === '--help') {
    console.log(help)
    return args.includes('--help') ? 0 : 1
  }
  const output = mode === 'export' ? rest.shift() : undefined
  const opts = {}
  const names = new Set(['format', 'child', 'week', 'day', 'day-dates', 'table', 'columns', 'select', 'base-url'])
  while (rest.length) {
    const option = rest.shift()
    const key = option?.slice(2)
    const value = rest.shift()
    if (!option?.startsWith('--') || !names.has(key) || !value || value.startsWith('--') || Object.hasOwn(opts, key)) throw Error('options')
    opts[key] = value
  }
  if (input !== '-' && fs.statSync(input).size > 2_000_000) throw Error('size')
  const content = fs.readFileSync(input === '-' ? 0 : input, 'utf8')
  if (mode === 'inspect') {
    console.log(JSON.stringify(inspectSource(content, { format: opts.format }), null, 2))
    return 0
  }
  if (!output || !opts.child || !opts.week) throw Error('required')
  const columns = {}
  if (opts.columns) for (const pair of opts.columns.split(',')) {
    const match = pair.match(/^(subject|task|date)=(\d+)$/)
    if (!match || Object.hasOwn(columns, match[1])) throw Error('columns')
    columns[match[1]] = Number(match[2])
  }
  const result = exportSelection(content, {
    childId: opts.child, weekStart: opts.week, format: opts.format, day: opts.day,
    dayDates: opts['day-dates']?.split(','), tableIndex: opts.table === undefined ? undefined : Number(opts.table),
    columns, select: opts.select?.split(',').map(Number), baseUrl: opts['base-url']
  })
  fs.writeFileSync(output, JSON.stringify(result.week, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  console.log('Экспортировано заданий:', result.week.assignments.length, 'Пропущено ссылок:', result.omittedLinks)
  return 0
}

try { process.exitCode = main(process.argv.slice(2)) }
catch {
  console.error('Экспорт не завершён. Сначала выполни inspect, затем явно выбери даты, таблицу и колонки. Для HTML нужен Python 3. Существующий выходной файл не перезаписывается.')
  process.exitCode = 1
}
