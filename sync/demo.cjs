const { createEmulatorClient, createCloudClient } = require('./client.cjs')
const { createServiceSync } = require('./service-sync.cjs')
const { publishStoredScreenTime } = require('./screen-time.cjs')

// Cloud is only selected by an explicit, independently loaded test identity.
function connectDemo(store, { onError = () => {}, cloud } = {}) {
  if (process.env.KLODIK_PLAN_DEMO !== '1' || process.env.KLODIK_PLAN_SYNC !== '1') {
    throw new Error('Local demo flags are required')
  }
  if (cloud && (cloud.role !== 'service' || cloud.projectId !== process.env.KLODIK_CLOUD_PROJECT)) {
    throw Error('Wrong cloud test role or project')
  }
  const { childId, deviceId, email, password } = cloud || {
    childId: 'demo-child', deviceId: 'demo-laptop', email: 'demo-device@example.test', password: 'FamilyTest2027!'
  }
  const client = cloud ? createCloudClient(cloud) : createEmulatorClient({ familyId: 'demo-family' })
  const sync = createServiceSync({ client, store, childId, onError })
  let closed = false
  let connected = false
  let timer = null
  let resolveReady, rejectReady
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject })
  ready.catch(() => {})
  async function connect() {
    if (closed) return
    try {
      await client.signIn(email, password)
      if (closed) return
      await sync.reconcile()
      if (closed) return
      connected = true
      sync.start()
      resolveReady()
    } catch (error) {
      if (closed) return
      onError(error)
      timer = setTimeout(connect, 3000)
      timer.unref?.()
    }
  }
  connect()
  return {
    ready,
    async publishScreenTime() {
      if (closed || !connected) return false
      return publishStoredScreenTime({ client, store, childId, deviceId })
    },
    async resume() {
      if (closed || !connected) return false
      return sync.resume()
    },
    async flush() {
      if (closed || !connected) return false
      await sync.flush()
      return true
    },
    async close() {
      if (closed) return
      closed = true
      clearTimeout(timer)
      sync.stop()
      rejectReady(new Error('Demo connection closed'))
      await client.close()
      await sync.idle()
    }
  }
}
module.exports = { connectDemo }
