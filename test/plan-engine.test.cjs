const test = require('node:test')
const assert = require('node:assert/strict')
const { Readable } = require('node:stream')
const { serve } = require('../service/worker.cjs')
const { openStore } = require('../service/store.cjs')
const { createEngine } = require('../service/engine.cjs')
const { serviceTutor } = require('../service/tutor.cjs')
const { exercise, reading, demoTutor } = require('../service/demo.cjs')
const { assignment } = require('../service/model.cjs')

const { childId } = exercise
const sid = 'S-1-5-21-1-2-3-1001'
const sid2 = 'S-1-5-21-1-2-3-1002'
const attempt = (text, task = exercise, attemptId = 'a') => ({
  requestId: 'r', data: { subject: 'Чтение', messages: [{ role: 'user', text }],
    assignment: { id: task.id, version: task.version, attemptId } }
})
function setup(t, opts = {}) {
  const store = openStore(':memory:', { deviceId: 'laptop', childId })
  t.after(() => store.close())
  for (const task of [exercise, reading]) store.applyAssignment(task)
  const dispatch = createEngine({ store, childId, tutor: demoTutor, ...opts })
  const call = (operation, payload, callerSid = sid) => dispatch({ childId, callerSid, operation, payload })
  return { store, dispatch, call }
}

test('only the host picks a profile and the caller cannot supply a verdict', async t => {
  const { dispatch, call } = setup(t)
  await assert.rejects(dispatch({ callerSid: sid, childId: 'other', operation: 'plan.list' }), /Forbidden/)
  await assert.rejects(call('recordAttempt', {}), /Forbidden/)
  const payload = attempt('пока не знаю')
  payload.data.outcome = 'passed'
  const result = await call('ask', payload)
  assert.equal(result.progress.outcome, 'retry')
  assert.equal((await call('plan.get', { id: exercise.id }, sid2)).progress.attemptNo, 1)
})

test('lost cloud acknowledgement does not repeat model calls or leak answers into reports', async t => {
  const { call, store } = setup(t, { dailyLimit: 1, afterAttempt: async () => { throw Error('offline') } })
  const payload = attempt('Половина пути 9 км')
  const result = await call('ask', payload)
  assert.equal(result.progress.outcome, 'passed')
  assert.deepEqual((await call('ask', payload)).progress, result.progress)
  assert.match((await call('ask', attempt('ещё', exercise, 'b'))).error, /закончились/)
  assert.equal(store.pending().length, 3)
  assert.doesNotMatch(JSON.stringify(store.pending()), /Половина|км|messages|photo/)
})

test('no stale result is accepted if a task changes during the check', async t => {
  const { call, store } = setup(t)
  const pending = call('ask', attempt('9 км, половина'))
  store.applyAssignment({ ...exercise, version: 2, cancelled: true })
  assert.match((await pending).error, /изменилось/)
  assert.equal(store.getAttempt('a'), null)
  assert.equal(await call('plan.get', { id: exercise.id }), null)
  assert.deepEqual((await call('plan.list')).map(row => row.id), [reading.id])
})

test('stop only interrupts the same Windows account and request', async t => {
  const { call, store } = setup(t, { tutor: async (_, task, signal) =>
    new Promise(resolve => signal.addEventListener('abort', () => resolve({ outcome: 'passed', text: 'late' }))) })
  const pending = call('ask', attempt('answer'))
  assert.match((await call('ask', attempt('same'), sid2)).error, /уже проверяется/)
  assert.equal(await call('stop', { requestId: 'r' }, sid2), false)
  assert.equal(await call('stop', { requestId: 'wrong' }), false)
  assert.equal(await call('stop', { requestId: 'r' }), true)
  assert.match((await pending).error, /остановлен/)
  assert.equal(store.getAttempt('a'), null)
})

test('service chat and homework use the same tutor settings while preserving explicit overrides', async () => {
  for (const model of [undefined, 'other-model']) {
    const bodies = []
    const tutor = serviceTutor({ key: 'dummy', model, fetchImpl: async (_, opts) => {
      bodies.push(JSON.parse(opts.body))
      return Response.json({}, { status: 429 })
    } })
    for (const task of [null, exercise]) await tutor(attempt('Проверка').data, task, new AbortController().signal)
    assert.equal(bodies.length, 2)
    for (const body of bodies) {
      assert.equal(body.model, model || 'gpt-6.2-sol')
      assert.deepEqual(body.reasoning, model ? undefined : { effort: 'medium' })
      assert.equal(body.max_output_tokens, 1200)
    }
  }
})

test('reading needs two distinct questions, a retelling and both answers', async t => {
  for (const questions of [[], ['почему'], ['Как?', ' как? '], ['что', ' ']]) {
    assert.throws(() => assignment({ ...reading, questions }))
  }
  let body
  const tutor = serviceTutor({ key: 'dummy', fetchImpl: async (url, opts) => {
    body = JSON.parse(opts.body)
    return { ok: true, json: async () => ({ status: 'completed', output: [
      { type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ outcome: 'passed', text: 'Готово' }) }] }
    ] }) }
  } })
  const { call } = setup(t, { tutor, dailyLimit: 1 })
  const text = 'Пересказ: У реки ребята увидели мост и вернулись в дом.\nОтвет 1: Мост\nОтвет 2: '
  assert.match((await call('ask', attempt(text, reading))).error, /оба вопроса/)
  assert.equal(body, undefined)
  const reply = await call('ask', attempt(text + 'Дождь', reading))
  assert.equal(reply.progress.outcome, 'passed')
  assert.equal(body.store, false)
  assert.equal(body.model, 'gpt-6.2-sol')
  assert.deepEqual(body.reasoning, { effort: 'medium' })
  assert.equal(body.text.format.strict, true)
  assert.equal(body.input[0].role, 'user')
  assert.deepEqual(JSON.parse(body.input[0].content).questions, reading.questions)
  assert.equal(body.instructions.includes(reading.text), false)
})

test('API failure or malformed model output never records an attempt or exposes raw data', async t => {
  const responses = [
    { ok: false, status: 401, body: 'private' },
    { ok: true, json: async () => ({ status: 'incomplete', output: [] }) },
    { ok: true, json: async () => { throw Error('private') } }
  ]
  const { call, store } = setup(t, { tutor: serviceTutor({ key: 'dummy', fetchImpl: async () => responses.shift() }) })
  for (let i = 0; i < 3; i++) {
    const reply = await call('ask', attempt('тест'))
    assert.ok(reply.error)
    assert.doesNotMatch(JSON.stringify(reply), /dummy|private/)
    assert.equal(store.getAttempt('a'), null)
  }
})

test('worker rejects malformed requests without echoing input and keeps the plan readable without a key', async t => {
  const { dispatch } = setup(t, { tutor: null })
  const msg = { id: 'one', callerSid: sid, childId, operation: 'status' }
  const lines = ['private', JSON.stringify({ ...msg, callerSid: 'fake' }), JSON.stringify(msg),
    JSON.stringify({ ...msg, id: 'two', operation: 'plan.list' })]
  let output = ''
  await serve(Readable.from([lines.join('\n')]), { write: data => { output += data } }, dispatch)
  const replies = output.trim().split('\n').map(line => JSON.parse(line))
  assert.doesNotMatch(output, /private|fake/)
  assert.equal(replies.filter(r => r.error?.code === 'request_rejected').length, 2)
  assert.equal(replies.find(r => r.callerSid && r.id === 'one').result, 'unavailable-service')
  assert.equal(replies.find(r => r.id === 'two').result.length, 2)
})
