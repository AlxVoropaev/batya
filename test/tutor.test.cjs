const test = require('node:test')
const assert = require('node:assert/strict')
const { requestBody, ask } = require('../app/tutor.cjs')

const task = { subject: 'Математика', messages: [{ role: 'user', text: 'Как сложить две дроби?' }] }
const photo = 'data:image/jpeg;base64,ZmFrZQ=='

test('context is bounded and keeps the two latest images in order', () => {
  const messages = Array.from({ length: 25 }, (_, i) => ({
    role: i % 2 ? 'assistant' : 'user', text: String(i), photo: i % 2 ? '' : photo
  }))
  const body = requestBody({ ...task, messages }, 'model')
  assert.equal(body.store, false)
  assert.match(body.instructions, /Математика/)
  assert.equal(body.input.length, 19)
  assert.deepEqual(body.input[0], { role: 'user', content: '6' })
  assert.equal(body.input.filter(m => Array.isArray(m.content)).length, 2)
  assert.equal(body.input.at(-1).content[0].text, '24')
  assert.equal(body.input.at(-1).content[1].image_url, photo)
})

test('only text and inline JPEG images from the user are accepted', () => {
  for (const change of [{ role: 'system' }, { text: '' }, { text: 'a'.repeat(16001) },
    { photo: 'https://example.org/photo' }, { photo: 'file:///homework' }]) {
    assert.throws(() => requestBody({ ...task, messages: [{ ...task.messages[0], ...change }] }))
  }
  assert.equal(requestBody({ ...task, messages: [{ role: 'user', text: '', photo }] })
    .input[0].content[0].type, 'input_image')
})

test('returns only text from response messages', async t => {
  t.mock.method(global, 'fetch', async () => Response.json({
    output: [{ type: 'reasoning' }, { type: 'message', content: [{ text: 'Шаг 1' }, { text: 'Шаг 2' }] }]
  }))
  assert.deepEqual(await ask(task, 'fake', new AbortController().signal), { text: 'Шаг 1\nШаг 2' })
})

test('never returns raw API errors or credentials', async t => {
  t.mock.method(global, 'fetch', async () => new Response('secret', { status: 401 }))
  const result = await ask(task, 'secret', new AbortController().signal)
  assert.match(result.error, /ключ/)
  assert.doesNotMatch(result.error, /secret/)
})
