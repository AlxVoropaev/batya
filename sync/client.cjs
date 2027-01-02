const { initializeApp, deleteApp } = require('firebase/app')
const { initializeAuth, inMemoryPersistence, connectAuthEmulator, signInWithEmailAndPassword, signOut } = require('firebase/auth')
const { initializeFirestore, connectFirestoreEmulator, collection, doc, query, where, onSnapshot, getDocsFromServer, getDocFromServer, runTransaction, setDoc, writeBatch, terminate } = require('firebase/firestore')
const { randomUUID } = require('node:crypto')
const model = require('../service/model.cjs')
const { screenTime, screenTimeId } = require('./screen-time.cjs')

const ID = /^[A-Za-z0-9_-]{1,64}$/
function id(value) {
  if (typeof value !== 'string' || !ID.test(value)) throw new TypeError('Invalid identifier')
  return value
}
function progressId(raw) {
  const p = model.progress(raw)
  return `${p.assignmentId}~${p.version}~${p.attemptNo}~${p.deviceId}`
}
function endpoint(port) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new TypeError('Invalid emulator port')
  return port
}

// A production endpoint cannot be selected accidentally by a desktop client.
function createEmulatorClient({ projectId = 'demo-klodik-local', familyId, authPort = 9099, firestorePort = 8080, appName = randomUUID() }) {
  if (!/^demo-[a-z0-9-]+$/.test(projectId)) throw new TypeError('Only demo emulator projects are supported')
  id(familyId)
  endpoint(authPort)
  endpoint(firestorePort)
  return openClient({ projectId, apiKey: 'demo-local-key', appId: 'demo-klodik-app' },
    familyId, appName, { authPort, firestorePort })
}

function createCloudClient({ projectId, appId, apiKey, familyId, appName = randomUUID() }) {
  id(familyId)
  if (typeof projectId !== 'string' || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId) ||
      projectId.startsWith('demo-') || typeof appId !== 'string' || !/^1:[0-9]+:web:[a-f0-9]+$/.test(appId) ||
      typeof apiKey !== 'string' || !/^[A-Za-z0-9_-]{30,64}$/.test(apiKey)) throw Error('Invalid Firebase web app')
  if (process.env.FIRESTORE_EMULATOR_HOST || process.env.FIREBASE_AUTH_EMULATOR_HOST) {
    throw Error('Unset emulator variables for cloud mode')
  }
  return openClient({ projectId, apiKey, appId }, familyId, appName)
}

function openClient(options, familyId, appName, emulator) {
  const app = initializeApp(options, appName)
  const auth = initializeAuth(app, { persistence: inMemoryPersistence })
  if (emulator) connectAuthEmulator(auth, `http://127.0.0.1:${emulator.authPort}`, { disableWarnings: true })
  const db = initializeFirestore(app, { experimentalForceLongPolling: true })
  if (emulator) connectFirestoreEmulator(db, '127.0.0.1', emulator.firestorePort)
  const root = `families/${familyId}`
  const ref = (name, key) => doc(db, root, name, key)
  const assignmentQuery = childId => query(collection(db, root, 'assignments'), where('childId', '==', id(childId)))
  let closed = false
  const subscriptions = new Set()
  function subscribe(q, next, error, options = {}) {
    if (closed) throw new Error('Client is closed')
    const off = onSnapshot(q, options, next, error)
    const stop = () => { off(); subscriptions.delete(stop) }
    subscriptions.add(stop)
    return stop
  }
  return {
    async signIn(email, password) {
      const credential = await signInWithEmailAndPassword(auth, email, password)
      return { uid: credential.user.uid }
    },
    async signOut() { await signOut(auth) },
    getIdentity() { return auth.currentUser ? { uid: auth.currentUser.uid } : null },
    async bindDevice({ id: deviceId, serviceUid, childIds }) {
      id(deviceId); id(serviceUid)
      if (!Array.isArray(childIds) || !childIds.length || childIds.length > 10 || new Set(childIds).size !== childIds.length) throw new TypeError('Invalid child profiles')
      childIds.forEach(id)
      const batch = writeBatch(db)
      batch.set(ref('devices', deviceId), { id: deviceId, serviceUid, childIds, revoked: false })
      batch.set(ref('members', serviceUid), { role: 'service', active: true, deviceId })
      await batch.commit()
    },
    async revokeDevice(deviceId) {
      id(deviceId)
      const snapshot = await getDocFromServer(ref('devices', deviceId))
      if (!snapshot.exists()) throw new Error('Device does not exist')
      const device = snapshot.data()
      const batch = writeBatch(db)
      batch.update(ref('devices', deviceId), { revoked: true })
      batch.update(ref('members', device.serviceUid), { active: false })
      await batch.commit()
    },
    async publishAssignment(raw) {
      const incoming = model.assignment(raw)
      if (incoming.source !== 'parent') throw new TypeError('Only parent assignments are synchronized')
      return runTransaction(db, async tx => {
        const target = ref('assignments', incoming.id)
        const snapshot = await tx.get(target)
        if (snapshot.exists() && model.transition(snapshot.data(), incoming) === 'ignore') return false
        tx.set(target, incoming)
        return true
      })
    },
    async listAssignments(childId) {
      const snapshot = await getDocsFromServer(assignmentQuery(childId))
      return snapshot.docs.map(s => model.assignment(s.data()))
    },
    watchAssignments({ childId, onAssignment, onError = () => {} }) {
      return subscribe(assignmentQuery(childId), snapshot => {
        for (const change of snapshot.docChanges()) {
          if (change.type === 'removed' || change.doc.metadata.hasPendingWrites) continue // Cancellation is versioned, never deletion.
          try { onAssignment(model.assignment(change.doc.data())) } catch (error) { onError(error) }
        }
      }, onError)
    },
    async publishScreenTime(raw) {
      const value = screenTime(raw)
      return runTransaction(db, async tx => {
        const target = ref('screen_time', screenTimeId(value))
        const snapshot = await tx.get(target)
        if (snapshot.exists()) {
          const previous = screenTime(snapshot.data())
          if (previous.childId !== value.childId) throw new Error('Screen time identity conflict')
          if (previous.polledAt > value.polledAt) return false
          if (previous.polledAt === value.polledAt) {
            if (previous.ms !== value.ms) throw new Error('Screen time poll conflict')
            return false
          }
        }
        tx.set(target, value)
        return true
      })
    },
    async listScreenTime(childId) {
      const q = query(collection(db, root, 'screen_time'), where('childId', '==', id(childId)))
      const snapshot = await getDocsFromServer(q)
      return snapshot.docs.map(s => screenTime(s.data()))
    },
    watchScreenTime({ childId, onRows, onError = () => {} }) {
      const q = query(collection(db, root, 'screen_time'), where('childId', '==', id(childId)))
      return subscribe(q, snapshot => {
        if (snapshot.metadata.hasPendingWrites || snapshot.metadata.fromCache) return
        try { onRows(snapshot.docs.map(s => screenTime(s.data()))) } catch (error) { onError(error) }
      }, onError, { includeMetadataChanges: true })
    },
    async publishProgress(raw) {
      const value = model.progress(raw)
      await setDoc(ref('progress', progressId(value)), value)
    },
    async listProgress() {
      const snapshot = await getDocsFromServer(collection(db, root, 'progress'))
      return snapshot.docs.map(s => model.progress(s.data()))
    },
    watchProgress(onProgress, onError = () => {}) {
      return subscribe(collection(db, root, 'progress'), snapshot => {
        for (const change of snapshot.docChanges()) {
          if (change.type === 'removed' || change.doc.metadata.hasPendingWrites) continue
          try { onProgress(model.progress(change.doc.data())) } catch (error) { onError(error) }
        }
      }, onError)
    },
    async close() {
      if (closed) return
      closed = true
      for (const stop of subscriptions) stop()
      await terminate(db)
      await deleteApp(app)
    }
  }
}
module.exports = { createEmulatorClient, createCloudClient, progressId }
