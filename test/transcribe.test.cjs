const test = require('node:test')
const assert = require('node:assert/strict')
const { transcribe, maxBytes } = require('../app/transcribe.cjs')
const { createEngine } = require('../service/engine.cjs')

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

test('service dictation respects the daily limit, cancellation and ownership without grading attempts', async () => {
  let remaining = 2
  const dispatch = createEngine({
    childId: 'student', dailyLimit: 2, store: { reserveRequest: () => remaining-- > 0 },
    tutor: () => assert.fail('Unexpected chat request'),
    dictate: (data, signal) => {
      assert.deepEqual(data, sample)
      if (remaining === 1) return { text: 'Тест' }
      return new Promise(resolve => signal.addEventListener('abort', () => resolve({ text: 'Поздний ответ' })))
    }
  })
  const call = (operation, callerSid = 'sid', data = sample.toString('base64')) =>
    dispatch({ operation, callerSid, childId: 'student', payload: { requestId: 'voice', data } })
  await assert.rejects(call('transcribe', 'sid', 'invalid'), /recording/)
  assert.deepEqual(await call('transcribe'), { text: 'Тест' })
  const pending = call('transcribe')
  assert.equal(await call('stop', 'other'), false)
  assert.equal(await call('stop'), true)
  assert.match((await pending).error, /остановлен/)
  assert.match((await call('transcribe')).error, /запросы/)
})
