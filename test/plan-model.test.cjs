const test = require('node:test')
const assert = require('node:assert/strict')
const { assignment, progress, progressId, transition, delivery } = require('../service/model.cjs')

const task = {
  id: 'walk', childId: 'pupil', source: 'parent', version: 1,
  title: 'Половина пути', text: 'Как найти половину расстояния?', dueAt: null, cancelled: false
}
const receipt = {
  assignmentId: task.id, childId: task.childId, deviceId: 'laptop',
  version: 1, attemptNo: 0, outcome: 'received'
}
const answer = { ...receipt, attemptNo: 1, outcome: 'retry' }

test('delivery separates durable writes, receipts and checks on the same revision', () => {
  assert.equal(delivery(task, null, false), 'В очереди')
  assert.equal(delivery(task, null, true), 'Отправлено')
  assert.equal(delivery(task, receipt, true), 'Получено')
  assert.equal(delivery(task, answer, true), 'Проверено')
  assert.equal(progressId(answer), 'walk~1~1~laptop')
  assert.notEqual(progressId(receipt), progressId(answer))
  const delayed = { ...task, dueAt: '2027-03-04T10:00:00.000Z', version: 2 }
  assert.equal(transition(task, delayed), 'apply')
  assert.equal(delivery(delayed, answer, true), 'Отправлено')
  assert.equal(delivery(task, { ...answer, childId: 'else' }, true), 'Отправлено')
})

test('replays, cancellation before delivery and conflicting writers', () => {
  const cancelled = { ...task, version: 2, cancelled: true }
  assert.equal(transition(null, cancelled), 'apply')
  assert.equal(transition(cancelled, task), 'ignore')
  assert.equal(transition(cancelled, { ...cancelled }), 'ignore')
  assert.throws(() => transition(task, { ...task, text: 'Подмена' }), /version conflict/)
  for (const change of [{ id: 'other' }, { childId: 'other' }, { source: 'mojo' }]) {
    assert.throws(() => transition(task, { ...cancelled, ...change }), /identity/)
  }
})

test('documents reject invalid dates, identities, unknown fields and private payloads', () => {
  for (const change of [{ id: 'a/b' }, { text: ' ' }, { title: 'a'.repeat(161) }, { version: 1.1 },
    { source: 'other' }, { dueAt: '2027-02-29T00:00:00Z' }, { cancelled: 'no' }, { photo: 'fixture' }]) {
    assert.throws(() => assignment({ ...task, ...change }), TypeError)
  }
  for (const change of [{ outcome: 'passed' }, { attemptNo: -1 }, { attemptNo: 2 },
    { deviceId: '' }, { messages: [] }, { key: 'fixture' }]) {
    assert.throws(() => progress({ ...receipt, ...change }), TypeError)
  }
  assert.deepEqual(progress({ ...answer, outcome: 'passed' }), { ...answer, outcome: 'passed' })
})
