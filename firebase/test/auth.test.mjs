import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getDoc, setDoc, updateDoc, doc, setLogLevel } from 'firebase/firestore'
import { demo, seedDemo, connectDemo } from '../scripts/seed.mjs'

setLogLevel('silent')

test('real Auth emulator sign-in, parent binding and revoke enforce rules end to end', async () => {
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, '127.0.0.1:8080')
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, '127.0.0.1:9099')
  const fixture = await seedDemo()
  const parent = await connectDemo(demo.parentEmail, 'auth-parent')
  const service = await connectDemo(demo.serviceEmail, 'auth-service')
  try {
    assert.equal(parent.auth.currentUser.uid, fixture.parentUid)
    assert.equal(service.auth.currentUser.uid, fixture.serviceUid)
    const task = { id: 'auth-task', childId: demo.childId, source: 'parent', version: 1,
      title: 'Вымышленное задание', text: 'Прочитай один абзац.', dueAt: null, cancelled: false }
    const path = `families/${demo.familyId}/assignments/${task.id}`
    await setDoc(doc(parent.db, path), task)
    assert.deepEqual((await getDoc(doc(service.db, path))).data(), task)
    await assert.rejects(() => updateDoc(doc(service.db, path), { version: 2, cancelled: true }), { code: 'permission-denied' })
    await updateDoc(doc(parent.db, `families/${demo.familyId}/devices/${demo.deviceId}`), { revoked: true })
    // Force server read rather than returning an already-read local snapshot.
    const fresh = await connectDemo(demo.serviceEmail, 'revoked-service')
    try { await assert.rejects(() => getDoc(doc(fresh.db, path)), { code: 'permission-denied' }) }
    finally { await fresh.close() }
  } finally { await service.close(); await parent.close() }
})
