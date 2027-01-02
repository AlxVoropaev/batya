import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing'
import { doc, getDoc, getDocs, collection, query, where, setDoc, updateDoc, deleteDoc, writeBatch, setLogLevel } from 'firebase/firestore'

setLogLevel('silent')

const projectId = 'demo-klodik-local'
if (process.env.FIRESTORE_EMULATOR_HOST !== '127.0.0.1:8080' ||
  process.env.FIREBASE_AUTH_EMULATOR_HOST !== '127.0.0.1:9099') {
  throw new Error('Tests require the dedicated loopback Auth and Firestore emulators')
}
const rules = await readFile(new URL('../firestore.rules', import.meta.url), 'utf8')
assert(rules.includes("rules_version = '2'"))
let env
const path = (family, type, id) => `families/${family}/${type}/${id}`
const parent = () => env.authenticatedContext('parent-a').firestore()
const service = () => env.authenticatedContext('service-a').firestore()
const assignment = (changes = {}) => ({ id: 'task-1', childId: 'child-a', source: 'parent', version: 1,
  title: 'Прочитай вымышленный рассказ', text: 'Объясни, почему герой вернулся домой.', dueAt: null, cancelled: false, ...changes })
const result = (changes = {}) => ({ assignmentId: 'task-1', childId: 'child-a', deviceId: 'laptop-a',
  version: 1, attemptNo: 0, outcome: 'received', ...changes })
const resultId = data => `${data.assignmentId}~${data.version}~${data.attemptNo}~${data.deviceId}`
const ap = path('family-a', 'assignments', 'task-1')
const rp = data => path('family-a', 'progress', resultId(data))

async function bind(db, family, device, uid, children) {
  const batch = writeBatch(db)
  batch.set(doc(db, path(family, 'devices', device)), { id: device, serviceUid: uid, childIds: children, revoked: false })
  batch.set(doc(db, path(family, 'members', uid)), { role: 'service', active: true, deviceId: device })
  await batch.commit()
}

before(async () => {
  env = await initializeTestEnvironment({ projectId, firestore: { host: '127.0.0.1', port: 8080, rules } })
})
beforeEach(async () => {
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore()
    await Promise.all(['a', 'b'].map(async suffix => {
      await setDoc(doc(db, path(`family-${suffix}`, 'members', `parent-${suffix}`)), { role: 'parent', active: true, deviceId: null })
      await setDoc(doc(db, path(`family-${suffix}`, 'children', `child-${suffix}`)), { id: `child-${suffix}`, name: `Ученик ${suffix}` })
    }))
  })
  await bind(parent(), 'family-a', 'laptop-a', 'service-a', ['child-a'])
  await bind(env.authenticatedContext('parent-b').firestore(), 'family-b', 'laptop-b', 'service-b', ['child-b'])
  await setDoc(doc(parent(), ap), assignment())
})
after(async () => { await env?.cleanup() })

test('rules are loaded and deny unauthenticated and unspecified access', async () => {
  await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), ap)))
  await assertFails(setDoc(doc(parent(), path('family-a', 'arbitrary', 'one')), { value: true }))
  await assertFails(getDoc(doc(parent(), path('family-a', 'arbitrary', 'one'))))
})

test('parent and assigned service read their own tasks with a child-filtered query', async () => {
  assert.equal((await assertSucceeds(getDoc(doc(service(), ap)))).data().title, assignment().title)
  const q = query(collection(service(), 'families/family-a/assignments'), where('childId', '==', 'child-a'))
  assert.equal((await assertSucceeds(getDocs(q))).size, 1)
  await assertFails(getDocs(collection(service(), 'families/family-a/assignments')))
})

test('another family and spoofed role claims grant no access', async () => {
  await assertFails(getDoc(doc(env.authenticatedContext('parent-b').firestore(), ap)))
  await assertFails(setDoc(doc(env.authenticatedContext('parent-b').firestore(), ap), assignment({ version: 2 })))
  await assertFails(getDoc(doc(env.authenticatedContext('intruder', { role: 'parent', familyId: 'family-a' }).firestore(), ap)))
})

test('service cannot read tasks belonging to unassigned children', async () => {
  const other = path('family-a', 'assignments', 'other')
  await setDoc(doc(parent(), other), assignment({ id: 'other', childId: 'other-child' }))
  await assertFails(getDoc(doc(service(), other)))
})

test('service cannot create, alter, cancel, or delete an adult task', async () => {
  await assertFails(setDoc(doc(service(), path('family-a', 'assignments', 'new')), assignment({ id: 'new' })))
  await assertFails(updateDoc(doc(service(), ap), { version: 2, cancelled: true }))
  await assertFails(deleteDoc(doc(service(), ap)))
})

test('parent increments versions, may cancel, and can retry the identical write', async () => {
  await assertSucceeds(setDoc(doc(parent(), ap), assignment()))
  await assertFails(updateDoc(doc(parent(), ap), { title: 'Changed without version' }))
  await assertSucceeds(updateDoc(doc(parent(), ap), { version: 2, cancelled: true }))
  await assertFails(setDoc(doc(parent(), ap), assignment()))
  await assertFails(deleteDoc(doc(parent(), ap)))
})

test('offline adult may publish only the newest revision without replaying intermediate versions', async () => {
  const task = assignment({ id: 'offline', version: 2, cancelled: true })
  const ref = doc(parent(), path('family-a', 'assignments', task.id))
  await assertSucceeds(setDoc(ref, task))
  await assertSucceeds(updateDoc(ref, { version: 4, title: 'Новая редакция' }))
  await assertFails(updateDoc(ref, { version: 3 }))
  await assertFails(updateDoc(ref, { title: 'Изменение без версии' }))
})

test('task fields are bounded and extra or missing fields are denied', async () => {
  for (const change of [{ id: 'mismatch' }, { version: 0 }, { childId: 'bad/path' }, { source: 'system' },
    { title: '' }, { title: 'a'.repeat(161) }, { text: '' }, { text: 'a'.repeat(8001) },
    { dueAt: 'tomorrow' }, { cancelled: 'yes' }, { photo: 'private' }]) {
    await assertFails(setDoc(doc(parent(), ap), assignment({ version: 2, ...change })))
  }
  const missing = assignment({ version: 2 }); delete missing.dueAt
  await assertFails(setDoc(doc(parent(), ap), missing))
  await assertSucceeds(setDoc(doc(parent(), ap), assignment({ version: 2, dueAt: '2030-01-02T03:04:05.000Z' })))
})

test('service writes receipt and later attempts, repeated writes are idempotent', async () => {
  for (const data of [result(), result({ attemptNo: 1, outcome: 'retry' }), result({ attemptNo: 2, outcome: 'passed' })]) {
    await assertSucceeds(setDoc(doc(service(), rp(data)), data))
    await assertSucceeds(setDoc(doc(service(), rp(data)), data))
    assert.deepEqual((await getDoc(doc(parent(), rp(data)))).data(), data)
  }
  const data = result({ attemptNo: 1, outcome: 'retry' })
  await assertFails(updateDoc(doc(service(), rp(data)), { outcome: 'passed' }))
  await assertFails(deleteDoc(doc(service(), rp(data))))
})

test('reading task requires exactly two distinct bounded questions and kind together', async () => {
  const reading = assignment({ version: 2, kind: 'reading', questions: ['Почему герой ушёл?', 'Что изменилось в конце?'] })
  await assertSucceeds(setDoc(doc(parent(), ap), reading))
  for (const extra of [{ kind: 'reading' }, { questions: ['Один?', 'Другой?'] },
    { kind: 'reading', questions: ['Один?'] }, { kind: 'reading', questions: ['Один?', 'Два?', 'Три?'] },
    { kind: 'reading', questions: ['Одинаковый?', 'Одинаковый?'] }, { kind: 'reading', questions: ['', 'Другой?'] },
    { kind: 'reading', questions: ['a'.repeat(501), 'Другой?'] }, { kind: 'math', questions: ['Один?', 'Другой?'] }]) {
    await assertFails(setDoc(doc(parent(), ap), assignment({ version: 3, ...extra })))
  }
})

test('parent cannot fabricate results and service cannot attach private payloads', async () => {
  await assertFails(setDoc(doc(parent(), rp(result())), result()))
  await assertFails(setDoc(doc(service(), rp(result())), { ...result(), answer: 'private text' }))
})

test('progress must reference existing task, child, device, version and tuple ID', async () => {
  for (const change of [{ assignmentId: 'absent' }, { childId: 'child-b' }, { deviceId: 'laptop-b' }, { version: 2 },
    { attemptNo: 1 }, { outcome: 'passed' }, { outcome: 'bad' }, { attemptNo: -1 }, { version: 1.5 }]) {
    const data = result(change)
    await assertFails(setDoc(doc(service(), rp(data)), data))
  }
  await assertFails(setDoc(doc(service(), path('family-a', 'progress', 'wrong')), result()))
})

test('late result can retain its original version without changing the new task', async () => {
  await updateDoc(doc(parent(), ap), { version: 2, text: 'Исправленное задание' })
  const old = result({ attemptNo: 1, outcome: 'passed' })
  await assertSucceeds(setDoc(doc(service(), rp(old)), old))
  assert.equal((await getDoc(doc(parent(), ap))).data().version, 2)
})

test('parent binds a service atomically and service cannot give itself rights', async () => {
  await assertFails(setDoc(doc(parent(), path('family-a', 'devices', 'unbound')), { id: 'unbound', serviceUid: 'unbound', childIds: ['child-a'], revoked: false }))
  await assertFails(setDoc(doc(service(), path('family-a', 'members', 'service-a')), { role: 'parent', active: true, deviceId: null }))
  await assertFails(setDoc(doc(parent(), path('family-a', 'members', 'second-parent')), { role: 'parent', active: true, deviceId: null }))
  await assertSucceeds(bind(parent(), 'family-a', 'second', 'second-service', ['child-a']))
  await assertSucceeds(getDoc(doc(env.authenticatedContext('second-service').firestore(), ap)))
})

test('device revoke immediately removes service read, write and membership access', async () => {
  await updateDoc(doc(parent(), path('family-a', 'devices', 'laptop-a')), { revoked: true })
  await assertFails(getDoc(doc(service(), ap)))
  await assertFails(getDoc(doc(service(), path('family-a', 'members', 'service-a'))))
  await assertFails(setDoc(doc(service(), rp(result())), result()))
  await assertSucceeds(getDoc(doc(parent(), ap)))
})

test('membership revoke and child unassignment remove access', async () => {
  await updateDoc(doc(parent(), path('family-a', 'members', 'service-a')), { active: false })
  await assertFails(getDoc(doc(service(), ap)))
  await updateDoc(doc(parent(), path('family-a', 'members', 'service-a')), { active: true })
  await updateDoc(doc(parent(), path('family-a', 'devices', 'laptop-a')), { childIds: ['another'] })
  await assertFails(getDoc(doc(service(), ap)))
})

test('service cannot change its binding, inspect other members or transfer a device', async () => {
  await assertFails(updateDoc(doc(service(), path('family-a', 'devices', 'laptop-a')), { revoked: false }))
  await assertFails(getDoc(doc(service(), path('family-a', 'members', 'parent-a'))))
  await assertFails(updateDoc(doc(parent(), path('family-a', 'devices', 'laptop-a')), { serviceUid: 'other' }))
  await assertFails(updateDoc(doc(parent(), path('family-a', 'members', 'service-a')), { deviceId: 'other' }))
})

const screen = (changes = {}) => ({ childId: 'child-a', deviceId: 'laptop-a', profileId: 'study', day: '2030-01-02',
  ms: 60000, polledAt: '2030-01-02T03:04:05.000Z', ...changes })
const screenPath = data => path('family-a', 'screen_time', `${data.deviceId}~${data.profileId}~${data.day}`)
const event = (changes = {}) => ({ id: 'notice-1', childId: 'child-a', deviceId: 'laptop-a',
  type: 'family_signin_required', observedAt: '2030-01-02T03:04:05.000Z', ...changes })

test('parent writes strict versioned settings and service can only read its child', async () => {
  const ref = doc(parent(), path('family-a', 'settings', 'child-a'))
  const data = { childId: 'child-a', version: 2, readingEnabled: true }
  await assertSucceeds(setDoc(ref, data))
  await assertSucceeds(setDoc(ref, data))
  assert.deepEqual((await getDoc(doc(service(), ref.path))).data(), data)
  await assertFails(setDoc(doc(service(), ref.path), { ...data, version: 3 }))
  await assertFails(setDoc(ref, { ...data, readingEnabled: false }))
  await assertSucceeds(setDoc(ref, { ...data, version: 4, readingEnabled: false }))
  await assertFails(setDoc(ref, { ...data, version: 3 }))
  for (const change of [{ childId: 'other' }, { readingEnabled: 'yes' }, { command: 'run' }]) {
    await assertFails(setDoc(ref, { ...data, version: 5, ...change }))
  }
  await assertFails(getDoc(doc(env.authenticatedContext('parent-b').firestore(), ref.path)))
  await assertFails(deleteDoc(ref))
})

test('service writes daily screen time, only newer polls may change it', async () => {
  const data = screen()
  const ref = doc(service(), screenPath(data))
  assert.equal((await assertSucceeds(getDoc(ref))).exists(), false)
  await assertFails(getDoc(doc(service(), screenPath(screen({ deviceId: 'laptop-b' })))))
  await assertFails(getDoc(doc(env.authenticatedContext('service-b').firestore(), ref.path)))
  await assertSucceeds(setDoc(ref, data))
  await assertSucceeds(setDoc(ref, data))
  await assertFails(setDoc(ref, { ...data, ms: 0 }))
  await assertFails(setDoc(ref, { ...data, polledAt: '2030-01-02T03:04:04.999Z' }))
  const newer = { ...data, ms: 0, polledAt: '2030-01-02T03:04:05.001Z' }
  await assertSucceeds(setDoc(ref, newer))
  assert.equal((await getDoc(doc(parent(), ref.path))).data().ms, 0)
  await assertSucceeds(setDoc(ref, { ...newer, ms: null, polledAt: '2030-01-02T03:04:05.002Z' }))
  assert.equal((await getDoc(doc(parent(), ref.path))).data().ms, null)
  await assertFails(setDoc(doc(parent(), ref.path), { ...newer, polledAt: '2030-01-02T03:04:06.000Z' }))
  await assertFails(deleteDoc(ref))
})

test('screen time rejects private fields, malformed values, other children and other devices', async () => {
  for (const change of [{ childId: 'child-b' }, { deviceId: 'laptop-b' }, { profileId: 'bad/path' },
    { day: 'tomorrow' }, { day: '2030-13-02' }, { ms: -1 }, { ms: 1.5 }, { ms: '0' },
    { polledAt: '2030-01-02T03:04:05Z' }, { polledAt: '2030-01-02T03:04:05.000+03:00' },
    { polledAt: '2030-01-02T25:04:05.000Z' }, { name: 'Private' }]) {
    const data = screen(change)
    const id = change.profileId === 'bad/path' ? screenPath(screen()) : screenPath(data)
    await assertFails(setDoc(doc(service(), id), data))
  }
  await assertFails(setDoc(doc(service(), path('family-a', 'screen_time', 'wrong')), screen()))
  const missing = screen(); delete missing.ms
  await assertFails(setDoc(doc(service(), screenPath(screen())), missing))
})

test('service publishes only strict immutable Family Safety notifications', async () => {
  const data = event()
  const ref = doc(service(), path('family-a', 'events', data.id))
  await assertSucceeds(setDoc(ref, data))
  await assertSucceeds(setDoc(ref, data))
  assert.deepEqual((await getDoc(doc(parent(), ref.path))).data(), data)
  await assertFails(updateDoc(ref, { type: 'family_unavailable' }))
  await assertFails(deleteDoc(ref))
  const next = event({ id: 'notice-2', type: 'family_unavailable' })
  await assertSucceeds(setDoc(doc(service(), path('family-a', 'events', next.id)), next))
  for (const change of [{ id: 'mismatch' }, { childId: 'child-b' }, { deviceId: 'laptop-b' },
    { type: 'command' }, { observedAt: '2030-01-02T03:04:05Z' }, { token: 'private' }]) {
    await assertFails(setDoc(doc(service(), path('family-a', 'events', 'notice-3')), event({ id: 'notice-3', ...change })))
  }
  await assertFails(setDoc(doc(parent(), path('family-a', 'events', 'adult-notice')), event({ id: 'adult-notice' })))
})

test('revoked service and foreign parent cannot access settings, screen time or events', async () => {
  const data = screen()
  const notice = event()
  await setDoc(doc(service(), screenPath(data)), data)
  await setDoc(doc(service(), path('family-a', 'events', notice.id)), notice)
  await setDoc(doc(parent(), path('family-a', 'settings', 'child-a')), { childId: 'child-a', version: 1, readingEnabled: true })
  await updateDoc(doc(parent(), path('family-a', 'devices', 'laptop-a')), { revoked: true })
  for (const p of [screenPath(data), path('family-a', 'events', notice.id), path('family-a', 'settings', 'child-a')]) {
    await assertFails(getDoc(doc(service(), p)))
    await assertFails(getDoc(doc(env.authenticatedContext('parent-b').firestore(), p)))
  }
  await assertFails(setDoc(doc(service(), screenPath(data)), data))
  await assertFails(setDoc(doc(service(), path('family-a', 'events', notice.id)), notice))
})
