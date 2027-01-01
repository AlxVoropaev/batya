const { spawn } = require('node:child_process')
const { createInterface } = require('node:readline')
const path = require('node:path')
const fs = require('node:fs')

let sensor
function stopLid() {
  if (!sensor) return
  clearTimeout(sensor.timeout)
  sensor.child.kill()
  sensor = null
}

function watchLid(app, report) {
  let executable, args = []
  if (process.platform === 'darwin') {
    executable = app.isPackaged ? path.join(process.resourcesPath, 'lid-angle')
      : path.join(app.getAppPath(), 'build/generated/lid-angle')
  } else if (process.platform === 'win32') {
    executable = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
    args = ['-NoProfile', '-NonInteractive', '-Command', fs.readFileSync(path.join(__dirname, 'lid.ps1'), 'utf8')]
  } else return report(null)

  const child = spawn(executable, args, {
    windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
    env: process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP } : {}
  })
  sensor = { child }
  function unavailable() {
    if (sensor?.child !== child) return
    stopLid()
    report(null)
  }
  child.once('error', unavailable)
  child.once('close', unavailable)
  sensor.timeout = setTimeout(unavailable, 6000)
  createInterface({ input: child.stdout }).on('line', line => {
    if (sensor?.child !== child) return
    if (!/^\d{1,3}$/.test(line) || Number(line) > 360) return unavailable()
    clearTimeout(sensor.timeout)
    sensor.timeout = setTimeout(unavailable, 3500)
    report(Number(line))
  })
}
module.exports = { watchLid, stopLid }
