'use strict'
// The Mac admin and development clients use this separate test environment.
// Each process loads its own synthetic identity, never an administrative key.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { identifier } = require('../service/model.cjs')

// Keep the existing SQLite queues and attempt counters in the original profile.
function supportDir(suffix, ...parts) {
  const root = path.join(os.homedir(), 'Library', 'Application Support')
  const previous = path.join(root, 'batya-' + suffix, ...parts)
  return fs.existsSync(previous) ? previous : path.join(root, 'klodik-' + suffix, ...parts)
}

function cloudDir(projectId) {
  if (typeof projectId !== 'string' || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId) ||
      projectId.startsWith('demo-')) throw Error('Invalid cloud test project')
  return supportDir('cloud-test', projectId)
}

// A cloud device has one durable attempt counter across temporary Electron
// profiles. Recreating it could reuse a Firestore report ID with a new result.
function planDirectory({ projectId, familyId, deviceId }) {
  return path.join(cloudDir(projectId), identifier(familyId), identifier(deviceId))
}

function readIdentity(role, projectId = process.env.KLODIK_CLOUD_PROJECT) {
  if (!['parent', 'service'].includes(role)) throw Error('Invalid test role')
  const dir = cloudDir(projectId)
  const file = path.join(dir, role + '.json')
  const stat = fs.lstatSync(file)
  if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077)) throw Error('Unsafe test identity permissions')
  const config = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (config.projectId !== projectId || config.role !== role || config.testOnly !== true ||
      !config.email?.endsWith('@example.test') || typeof config.password !== 'string' ||
      config.password.length < 24) throw Error('Invalid cloud test identity')
  for (const id of [config.familyId, config.deviceId, config.childId]) identifier(id)
  return config
}
module.exports = { supportDir, cloudDir, planDirectory, readIdentity }
