const { app, BrowserWindow, ipcMain, net, safeStorage, session, Menu, shell } = require('electron')
const { pathToFileURL } = require('node:url')
const fs = require('node:fs/promises')
const path = require('node:path')
const { ask } = require('./tutor.cjs')
const { transcribe, isRecording } = require('./transcribe.cjs')
const { createUpdates } = require('./updates.cjs')
const { watchLid, stopLid } = require('./lid.cjs')

// Keep existing chats and settings in place. Never override an explicit test profile.
if (!app.commandLine.hasSwitch('user-data-dir')) {
  const previous = path.join(app.getPath('appData'), 'Батя')
  if (require('node:fs').existsSync(previous)) app.setPath('userData', previous)
}
const plan = require('./plan-client.cjs').connectPlan(app)

const page = path.join(__dirname, 'index.html')
const pageUrl = pathToFileURL(page).href
const keyFile = path.join(app.getPath('userData'), 'openai.bin')
const envKey = process.env.OPENAI_API_KEY?.trim()
let window, active
let microphone = false

function handle(channel, callback) {
  ipcMain.handle(channel, (event, ...args) => {
    const frame = event.senderFrame
    if (!frame || frame !== window?.webContents.mainFrame || frame.url !== pageUrl) {
      throw Error('Forbidden')
    }
    return callback(...args)
  })
}

async function status() {
  if (plan) return plan.request('status', {}).catch(() => 'unavailable-service')
  if (envKey) return 'env'
  return fs.access(keyFile).then(() => 'saved', () => 'missing')
}

handle('status', status)
handle('microphone', enabled => {
  microphone = enabled === true && window.isVisible()
  return microphone
})
handle('plan-enabled', () => Boolean(plan))
handle('plan-list', () => plan ? plan.request('plan.list', {}) : [])
handle('lid-watch', enabled => {
  stopLid()
  if (enabled === true && window.isVisible()) watchLid(app, angle => window?.webContents.send('lid-angle', angle))
})
handle('set-key', async key => {
  if (plan) return 'unavailable'
  if (envKey) return 'env'
  if (key === '') {
    await fs.rm(keyFile, { force: true })
  } else {
    if (typeof key !== 'string' || !/^sk-[!-~]{12,500}$/.test(key)) return 'invalid'
    if (!await safeStorage.isAsyncEncryptionAvailable()) return 'unavailable'
    const bytes = await safeStorage.encryptStringAsync(key)
    await fs.writeFile(keyFile, bytes, { mode: 0o600 })
  }
  return status()
})
handle('stop', () => active?.abort())
handle('ask', data => request('ask', data))
handle('transcribe', bytes => {
  if (!isRecording(bytes)) return { error: 'Не удалось прочитать запись.' }
  return request('transcribe', bytes)
})
async function request(operation, data) {
  if (active) return { error: 'Дождись предыдущего ответа.' }
  const controller = new AbortController()
  active = controller
  try {
    if (plan) {
      const requestId = require('node:crypto').randomUUID()
      controller.signal.addEventListener('abort', () => {
        plan.request('stop', { requestId }).catch(() => {})
      }, { once: true })
      if (operation === 'transcribe') data = Buffer.from(data).toString('base64')
      return await plan.request(operation, { requestId, data }).catch(() => ({
        error: 'Служба Клодика недоступна. Когда связь появится, повтори отправку.'
      }))
    }
    const key = envKey || (await safeStorage.decryptStringAsync(await fs.readFile(keyFile))).result
    const send = operation === 'transcribe' ? transcribe : ask
    return await send(data, key, controller.signal, net)
  } catch {
    return { error: 'Не удалось прочитать ключ. Укажи его заново в настройках.' }
  } finally {
    active = null
  }
}

function createWindow() {
  window = new BrowserWindow({
    width: 1220, height: 830, minWidth: 720, minHeight: 580,
    backgroundColor: '#fefdfb', autoHideMenuBar: true,
    ...(process.platform === 'darwin' && { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 18, y: 16 } }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      sandbox: true, contextIsolation: true, nodeIntegration: false
    }
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', event => event.preventDefault())
  function cleanup() {
    microphone = false
    stopLid()
    active?.abort()
  }
  window.webContents.on('did-start-navigation', cleanup)
  window.webContents.on('render-process-gone', cleanup)
  window.on('closed', () => { cleanup(); window = null })
  window.loadFile(page)
}

app.whenReady().then(() => {
  if (plan?.resume) require('electron').powerMonitor.on('resume', () => plan.resume().catch(() => {}))
  const enabled = app.isPackaged && ['win32', 'darwin'].includes(process.platform)
  // Squirrel.Mac needs a consistent signing identity across releases.
  const installable = process.platform === 'win32' || require('../package.json').macDeveloperId === 'yes'
  const updates = createUpdates(enabled ? require('electron-updater').autoUpdater : null,
    installable, status => window?.webContents.send('update-status', status))
  handle('updates', () => updates.status())
  handle('check-updates', () => { updates.check() })
  handle('open-release', () => shell.openExternal('https://github.com/AlxVoropaev/klodik/releases/latest'))
  function localMedia(contents, permission, details) {
    return permission === 'media' && contents === window?.webContents &&
      details.isMainFrame && details.requestingUrl === pageUrl
  }
  function allowedMedia(type) {
    return type === 'video' || (type === 'audio' && microphone && window.isVisible())
  }
  session.defaultSession.setPermissionRequestHandler((contents, permission, reply, details) => {
    reply(localMedia(contents, permission, details) &&
      details.mediaTypes?.length === 1 && allowedMedia(details.mediaTypes[0]))
  })
  session.defaultSession.setPermissionCheckHandler((contents, permission, _origin, details) =>
    localMedia(contents, permission, details) && allowedMedia(details.mediaType))
  if (process.platform !== 'darwin') Menu.setApplicationMenu(null)
  createWindow()
  if (enabled) {
    updates.check()
    setInterval(updates.check, 6 * 60 * 60 * 1000).unref()
  }
  app.on('activate', () => { if (!window) createWindow() })
})
app.on('will-quit', () => plan?.close())
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
