const { execFile } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

// The Windows host installation owns this path. Never accept executable or
// service parameters from the renderer, an assignment or a remote document.
function hostClient(executable) {
  return (operation, payload) => new Promise((resolve, reject) => {
    const id = randomUUID()
    const fail = () => reject(Error('Служба недоступна'))
    const child = execFile(executable, ['--client'], {
      windowsHide: true, timeout: 100000, maxBuffer: 10 * 1024 * 1024
    }, (error, stdout) => {
      if (error) return fail()
      try {
        const reply = JSON.parse(stdout)
        if (reply.id !== id || reply.error) return fail()
        resolve(reply.result)
      } catch { fail() }
    })
    child.stdin.on('error', fail)
    child.stdin.end(JSON.stringify({ id, operation, payload }) + '\n')
  })
}

function connectPlan(app) {
  if (!app.isPackaged && process.env.BATYA_PLAN_DEMO === '1') {
    // Keep demo data, keys and chat history separate from the user's profile.
    const online = process.env.BATYA_PLAN_SYNC === '1'
    const cloud = online && process.env.BATYA_CLOUD_PROJECT
      ? require('../sync/cloud.cjs').readIdentity('service') : undefined
    const name = cloud ? 'plan-cloud-' + cloud.projectId + '-' + cloud.familyId : online ? 'plan-sync-demo' : 'plan-demo'
    const dir = path.join(app.getPath('userData'), name)
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    app.setPath('userData', dir)
    const data = cloud ? require('../sync/cloud.cjs').planDirectory(cloud) : dir
    if (cloud) fs.mkdirSync(data, { recursive: true, mode: 0o700 })
    return require('../service/demo.cjs').openDemo(data, cloud)
  }
  if (process.platform !== 'win32') return null
  const executable = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Batya', 'host', 'Batya.Service.exe')
  if (!fs.existsSync(executable)) return null
  return { request: hostClient(executable), close() {} }
}

module.exports = { connectPlan }
