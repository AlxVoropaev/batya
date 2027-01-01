const { openStore } = require('../../service/store.cjs')
const { createImporter, readJson } = require('./import.cjs')

if (process.argv.length !== 7) {
  console.log('node integrations/mojo/cli.cjs INPUT.json DATABASE.sqlite STATE.json DEVICE_ID CHILD_ID')
  process.exitCode = 1
} else {
  let store
  try {
    const [input, database, stateFile, deviceId, childId] = process.argv.slice(2)
    store = openStore(database, { deviceId, childId })
    const result = createImporter({ store, stateFile, childId }).importWeek(readJson(input))
    console.log('Заданий обработано:', result.imported, 'Активных:', result.active)
  } catch {
    console.error('Импорт не завершён. Проверь локальный JSON, профиль и доступ к файлам.')
    process.exitCode = 1
  } finally {
    store?.close()
  }
}
