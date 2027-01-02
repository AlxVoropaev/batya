const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { openAnki } = require('./adapter.cjs')

// Every response is synthetic. The demo never opens a network connection.
async function main() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'klodik-anki-demo-'))
  let state = 'before'
  const now = new Date('2027-01-01T10:00:00.000Z')
  const adapter = openAnki({ database: path.join(directory, 'anki.sqlite'), childId: 'demo-child', deckName: 'Demo English', dayStartHour: 4, now: () => now,
    fetchImpl: async (url, options) => {
      if (state === 'unavailable') throw Error('Anki is closed')
      const { action, params } = JSON.parse(options.body)
      let result
      if (action === 'deckNamesAndIds') result = { 'Demo English': 1 }
      if (action === 'getDeckStats') result = { 1: { review_count: state === 'before' ? 2 : 0 } }
      if (action === 'findCards') result = params.query.includes('is:learn') ? [] :
        params.query.includes('rated:1') ? (state === 'before' ? [] : [101, 102]) : (state === 'before' ? [101, 102] : [])
      if (action === 'getReviewsOfCards') result = Object.fromEntries(params.cards.map(id => [id, state === 'before' ? [] : [{ id: now.getTime() - 1000, ease: 3, type: 1 }]]))
      return { ok: true, json: async () => ({ result, error: null }) }
    } })
  try {
    for (state of ['before', 'after', 'unavailable']) console.log(JSON.stringify(await adapter.poll(), null, 2))
  } finally {
    adapter.close()
    fs.rmSync(directory, { recursive: true, force: true })
  }
}
main().catch(() => { console.error('Не удалось выполнить демонстрацию Anki.'); process.exitCode = 1 })
