const test = require('node:test')
const assert = require('node:assert/strict')
const { transcribe, maxBytes } = require('../app/transcribe.cjs')

const sample = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 1, 2, 3])
const signal = new AbortController().signal

test('dictation sends only a WebM recording and a transcription model', async t => {
  const fetch = t.mock.fn(async () => Response.json({ text: '  Привет!  ' }))
  assert.deepEqual(await transcribe(sample, 'fake', signal, { fetch }), { text: 'Привет!' })
  const [url, options] = fetch.mock.calls[0].arguments
  assert.equal(url, 'https://api.openai.com/v1/audio/transcriptions')
  assert.equal(options.redirect, 'error')
  assert.equal(options.credentials, 'omit')
  assert.equal(options.headers.Authorization, 'Bearer fake')
  const form = await new Request(url, options).formData()
  assert.deepEqual([...form.keys()].sort(), ['file', 'model'])
  assert.equal(form.get('model'), 'gpt-transcribe')
  const file = form.get('file')
  assert.equal(file.type, 'audio/webm')
  assert.equal(file.name, 'voice.webm')
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), sample)
})

test('rejects invalid recordings before transport and hides raw transcription failures', async t => {
  const fetch = t.mock.fn(async () => new Response('private', { status: 401 }))
  for (const data of [null, 'voice', Buffer.alloc(20), Buffer.concat([sample, Buffer.alloc(maxBytes)])]) {
    assert.ok((await transcribe(data, 'fake', signal, { fetch })).error)
  }
  assert.equal(fetch.mock.callCount(), 0)
  assert.match((await transcribe(sample, 'fake', signal, { fetch })).error, /ключ/)
  assert.match((await transcribe(sample, 'fake', signal, { fetch: async () => Response.json({ text: ' ' }) })).error, /расслышал/)
  const failure = await transcribe(sample, 'fake', signal, { fetch: async () => { throw Error('private') } })
  assert.doesNotMatch(failure.error, /private|fake/)
})
