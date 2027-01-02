'use strict'
// One-time bootstrap for a dedicated test project. Run outside Electron, with
// the signed-in Firebase CLI. Neither application loads firebase-tools.
const fs = require('node:fs')
const path = require('node:path')
const { randomBytes } = require('node:crypto')
const { initializeApp, deleteApp } = require('firebase/app')
const { initializeAuth, inMemoryPersistence, createUserWithEmailAndPassword, signInWithEmailAndPassword } = require('firebase/auth')
const { getFirestore, terminate, doc, writeBatch } = require('firebase/firestore')
const { cloudDir } = require('../../sync/cloud.cjs')
const { Client } = require('../node_modules/firebase-tools/lib/apiv2.js')
const { selectAccount } = require('../node_modules/firebase-tools/lib/auth.js')
const { requireAuth } = require('../node_modules/firebase-tools/lib/requireAuth.js')

const skipLog = { body: true, resBody: true, queryParams: true }
let stage = 'project'
async function main(projectId, appId) {
  if (!/^(?:klodik-test-[a-z0-9-]+|batya-test-6f738375)$/.test(projectId) || !/^1:[0-9]+:web:[a-f0-9]+$/.test(appId) ||
      process.env.FIRESTORE_EMULATOR_HOST || process.env.FIREBASE_AUTH_EMULATOR_HOST) throw Error()
  const dir = cloudDir(projectId)
  stage = 'CLI sign-in'
  const account = selectAccount(undefined, process.cwd())
  if (!account) throw Error()
  await requireAuth({ ...account, projectId, nonInteractive: true })
  const firebase = new Client({ urlPrefix: 'https://firebase.googleapis.com' })
  const firestore = new Client({ urlPrefix: 'https://firestore.googleapis.com' })
  stage = 'web app'
  const config = (await firebase.get('/v1beta1/projects/' + projectId + '/webApps/' + appId + '/config', { skipLog })).body
  if (config.projectId !== projectId || config.appId !== appId || !config.apiKey) throw Error()
  const web = { projectId, appId, apiKey: config.apiKey }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const stat = fs.lstatSync(dir)
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077)) throw Error()

  const parentFile = path.join(dir, 'parent.json')
  const familyId = fs.existsSync(parentFile)
    ? require('../../sync/cloud.cjs').readIdentity('parent', projectId).familyId
    : 'test-' + randomBytes(10).toString('hex')
  const shared = { ...web, testOnly: true, familyId, childId: 'test-child', deviceId: 'mac-test' }
  const apps = []
  let db
  async function identity(role) {
    stage = role + ' account'
    const file = path.join(dir, role + '.json')
    if (!fs.existsSync(file)) {
      const fixture = { ...shared, role, email: role + '-' + randomBytes(12).toString('hex') + '@example.test',
        password: randomBytes(32).toString('base64url') + '4aA!' }
      fs.writeFileSync(file, JSON.stringify(fixture), { mode: 0o600, flag: 'wx' })
    }
    const saved = require('../../sync/cloud.cjs').readIdentity(role, projectId)
    if (saved.familyId !== familyId || saved.appId !== appId || saved.apiKey !== web.apiKey) throw Error()
    const app = initializeApp(web, role)
    apps.push(app)
    const auth = initializeAuth(app, { persistence: inMemoryPersistence })
    let account
    try { account = await createUserWithEmailAndPassword(auth, saved.email, saved.password) }
    catch (error) {
      if (error.code !== 'auth/email-already-in-use') throw error
      account = await signInWithEmailAndPassword(auth, saved.email, saved.password)
    }
    return { uid: account.user.uid, app }
  }
  try {
    const parent = await identity('parent')
    const service = await identity('service')
    if (parent.uid === service.uid) throw Error()
    stage = 'initial family membership'
    const root = 'families/' + familyId
    const base = '/v1/projects/' + projectId + '/databases/(default)/documents/' + root
    // Never update a pre-existing member or re-enable a revoked binding.
    const response = await firestore.post(base + '/members', { fields: {
      role: { stringValue: 'parent' }, active: { booleanValue: true }, deviceId: { nullValue: null }
    } }, { queryParams: { documentId: parent.uid }, resolveOnHTTPError: true, skipLog })
    if (![200, 409].includes(response.status)) throw Object.assign(Error(), { status: response.status })
    const existing = await firestore.get(base + '/devices/' + shared.deviceId, { resolveOnHTTPError: true, skipLog })
    if (existing.status === 200) {
      const fields = existing.body.fields
      if (fields.serviceUid?.stringValue !== service.uid || fields.revoked?.booleanValue !== false) throw Error()
      console.log('Existing test binding retained.')
      return
    }
    if (existing.status !== 404) throw Error()
    stage = 'parent binding'
    db = getFirestore(parent.app)
    const batch = writeBatch(db)
    batch.set(doc(db, root, 'children', shared.childId), { id: shared.childId, name: 'Тестовый ученик' })
    batch.set(doc(db, root, 'members', service.uid), { role: 'service', deviceId: shared.deviceId, active: true })
    batch.set(doc(db, root, 'devices', shared.deviceId), { id: shared.deviceId, serviceUid: service.uid,
      childIds: [shared.childId], revoked: false })
    await batch.commit()
    console.log('Two test users and the test laptop are connected to', projectId)
  } finally {
    if (db) await terminate(db)
    await Promise.all(apps.map(app => deleteApp(app)))
  }
}
main(...process.argv.slice(2)).catch(error => {
  const code = error.code || error.status || error.context?.response?.statusCode
  console.error('Cloud bootstrap failed at', stage, code && /^[a-z0-9/-]+$/i.test(String(code)) ? code : '')
  process.exitCode = 1
})
