const fs = require('node:fs')
const path = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const { identifier, assignment, progress, progressId } = require('./model.cjs')

function inspect(db, { childId, deviceId }) {
  const integrity = db.prepare('PRAGMA integrity_check').all()
  if (integrity.length !== 1 || Object.values(integrity[0])[0] !== 'ok' || db.prepare('PRAGMA foreign_key_check').all().length) throw Error('Database integrity failed')
  const version = db.prepare('PRAGMA user_version').get().user_version
  if (![1, 2].includes(version)) throw Error('Unsupported database version')
  const identities = db.prepare('SELECT singleton, child_id, device_id FROM identity').all()
  if (identities.length !== 1 || identities[0].singleton !== 1 || identities[0].child_id !== childId || identities[0].device_id !== deviceId) throw Error('Database identity does not match')
  const assignments = db.prepare('SELECT id, version, source, cancelled, body FROM assignments').all()
  const plan = new Map()
  for (const row of assignments) {
    const item = assignment(JSON.parse(row.body))
    if (item.childId !== childId || item.id !== row.id || item.version !== row.version || item.source !== row.source || Number(item.cancelled) !== row.cancelled) throw Error('Assignment identity does not match')
    plan.set(item.id, item)
  }
  const verifyProgress = row => {
    const item = progress(JSON.parse(row.body))
    if (item.childId !== childId || item.deviceId !== deviceId) throw Error('Progress identity does not match')
    if (!plan.has(item.assignmentId) || item.version > plan.get(item.assignmentId).version) throw Error('Progress has no assignment')
    return item
  }
  const attempts = db.prepare('SELECT id, assignment_id, version, attempt_no, body FROM attempts').all()
  for (const row of attempts) {
    identifier(row.id)
    const item = verifyProgress(row)
    if (item.assignmentId !== row.assignment_id || item.version !== row.version || item.attemptNo !== row.attempt_no || item.outcome === 'received') throw Error('Invalid attempt')
  }
  for (const row of db.prepare('SELECT assignment_id, body FROM progress').all()) {
    if (verifyProgress(row).assignmentId !== row.assignment_id) throw Error('Invalid progress')
  }
  const pending = db.prepare('SELECT id, body FROM outbox').all()
  for (const row of pending) {
    const item = verifyProgress(row)
    if (progressId(item) !== row.id || plan.get(item.assignmentId).source !== 'parent') throw Error('Invalid outbound identifier')
  }
  for (const row of db.prepare('SELECT profile_id, day, ms, polled_at FROM screen_time').all()) {
    identifier(row.profile_id)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row.day) || !Number.isFinite(Date.parse(row.day)) || new Date(row.day).toISOString().slice(0, 10) !== row.day ||
        (row.ms !== null && (!Number.isSafeInteger(row.ms) || row.ms < 0)) || !Number.isFinite(Date.parse(row.polled_at))) throw Error('Invalid screen time')
  }
  if (version === 2) {
    for (const row of db.prepare('SELECT day, reserved FROM request_budget').all()) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(row.day) || !Number.isFinite(Date.parse(row.day)) || new Date(row.day).toISOString().slice(0, 10) !== row.day ||
          !Number.isSafeInteger(row.reserved) || row.reserved < 0) throw Error('Invalid request reservations')
    }
  }
  return { schemaVersion: version, assignments: assignments.length, attempts: attempts.length, pending: pending.length }
}

function copyChecked(source, destination, options) {
  if (!options || options.serviceStopped !== true) throw Error('Stop the service before copying its database')
  const { childId, deviceId } = options
  identifier(childId)
  identifier(deviceId)
  if (typeof source !== 'string' || typeof destination !== 'string' || !source || !destination) throw Error('Invalid database path')
  const sourcePath = path.resolve(source)
  if (!fs.lstatSync(sourcePath).isFile()) throw Error('Source must be a regular database file')
  const realSource = fs.realpathSync(sourcePath)
  const destinationPath = path.join(fs.realpathSync(path.dirname(path.resolve(destination))), path.basename(destination))
  if (realSource === destinationPath || fs.existsSync(destinationPath)) throw Error('Destination must be new')
  const db = new DatabaseSync(realSource, { readOnly: true })
  let directory
  try {
    const result = inspect(db, options)
    directory = fs.mkdtempSync(path.join(path.dirname(destinationPath), '.klodik-backup-'))
    fs.chmodSync(directory, 0o700)
    const temporary = path.join(directory, 'checked.sqlite')
    fs.closeSync(fs.openSync(temporary, 'wx', 0o600))
    db.prepare('VACUUM INTO ?').run(temporary)
    fs.chmodSync(temporary, 0o600)
    const fd = fs.openSync(temporary, 'r+')
    try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
    const checked = new DatabaseSync(temporary, { readOnly: true })
    try {
      if (JSON.stringify(inspect(checked, options)) !== JSON.stringify(result)) throw Error('Copy verification failed')
    } finally { checked.close() }
    // A hard link publishes the checked file atomically and refuses an existing
    // destination, including a symlink introduced after the existence check.
    fs.linkSync(temporary, destinationPath)
    if (process.platform !== 'win32') {
      const parent = fs.openSync(path.dirname(destinationPath), 'r')
      try { fs.fsyncSync(parent) } finally { fs.closeSync(parent) }
    }
    return { path: destinationPath, childId, deviceId, ...result }
  } finally {
    db.close()
    if (directory) fs.rmSync(directory, { recursive: true, force: true })
  }
}

function backupStore(source, destination, options) {
  return copyChecked(source, destination, options)
}

function restoreStore(source, destination, options) {
  return copyChecked(source, destination, options)
}

module.exports = { backupStore, restoreStore }
