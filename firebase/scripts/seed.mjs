import { pathToFileURL } from 'node:url'
import { initializeApp, deleteApp } from 'firebase/app'
import { getAuth, connectAuthEmulator, signInWithEmailAndPassword } from 'firebase/auth'
import { getFirestore, connectFirestoreEmulator, doc, writeBatch, terminate } from 'firebase/firestore'

export const demo = Object.freeze({ projectId: 'demo-klodik-local', familyId: 'demo-family',
  childId: 'demo-child', deviceId: 'demo-laptop', parentEmail: 'demo-parent@example.test',
  serviceEmail: 'demo-device@example.test', password: 'FamilyTest2027!' })

export function guardLocal() {
  for (const [name, expected] of [['FIRESTORE_EMULATOR_HOST', '127.0.0.1:8080'],
    ['FIREBASE_AUTH_EMULATOR_HOST', '127.0.0.1:9099']]) {
    if (process.env[name] && process.env[name] !== expected) throw new Error('Only dedicated loopback emulators are allowed')
    process.env[name] = expected
  }
}

async function account(email) {
  const endpoint = 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:'
  const body = JSON.stringify({ email, password: demo.password, returnSecureToken: true })
  let response = await fetch(endpoint + 'signUp?key=demo-key', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })
  if (!response.ok) response = await fetch(endpoint + 'signInWithPassword?key=demo-key', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })
  if (!response.ok) throw new Error('Cannot create fictional emulator account')
  return (await response.json()).localId
}

export async function connectDemo(email, suffix = email) {
  guardLocal()
  const app = initializeApp({ projectId: demo.projectId, apiKey: 'demo-key', authDomain: 'demo-klodik-local.firebaseapp.com' }, `fixture-${suffix}`)
  const auth = getAuth(app)
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true })
  const db = getFirestore(app)
  connectFirestoreEmulator(db, '127.0.0.1', 8080)
  await signInWithEmailAndPassword(auth, email, demo.password)
  return { app, auth, db, close: async () => { await terminate(db); await deleteApp(app) } }
}

export async function seedDemo() {
  guardLocal()
  const parentUid = await account(demo.parentEmail)
  const serviceUid = await account(demo.serviceEmail)
  // This owner credential is accepted only by the loopback emulator. No privileged client key exists.
  const memberUrl = `http://127.0.0.1:8080/v1/projects/${demo.projectId}/databases/(default)/documents/families/${demo.familyId}/members/${parentUid}`
  const response = await fetch(memberUrl, { method: 'PATCH', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: { role: { stringValue: 'parent' }, active: { booleanValue: true }, deviceId: { nullValue: null } } }) })
  if (!response.ok) throw new Error('Cannot provision fictional parent in loopback emulator')
  const parent = await connectDemo(demo.parentEmail, 'seed')
  try {
    const base = `families/${demo.familyId}`
    const batch = writeBatch(parent.db)
    batch.set(doc(parent.db, `${base}/children/${demo.childId}`), { id: demo.childId, name: 'Тестовый ученик' })
    batch.set(doc(parent.db, `${base}/devices/${demo.deviceId}`), { id: demo.deviceId, serviceUid,
      childIds: [demo.childId], revoked: false })
    batch.set(doc(parent.db, `${base}/members/${serviceUid}`), { role: 'service', active: true, deviceId: demo.deviceId })
    await batch.commit()
  } finally { await parent.close() }
  return { ...demo, parentUid, serviceUid }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await seedDemo()
  console.log('Fictional local accounts and device binding ready:', result.familyId, result.childId, result.deviceId)
}
