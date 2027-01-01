const { app, BrowserWindow, ipcMain, safeStorage, session, Menu, shell } = require('electron')
const { pathToFileURL } = require('node:url')
const fs = require('node:fs/promises')
const path = require('node:path')
const { ask } = require('./tutor.cjs')
const { createUpdates } = require('./updates.cjs')

const page = path.join(__dirname, 'index.html')
const keyFile = path.join(app.getPath('userData'), 'openai.bin')
const envKey = process.env.OPENAI_API_KEY?.trim()
let window, active

function handle(channel, callback) {
  ipcMain.handle(channel, (event, ...args) => {
    const frame = event.senderFrame
    if (!frame || frame !== window?.webContents.mainFrame || frame.url !== pathToFileURL(page).href) {
      throw Error('Forbidden')
    }
    return callback(...args)
  })
}

async function status() {
  if (envKey) return 'env'
  return fs.access(keyFile).then(() => 'saved', () => 'missing')
}

handle('status', status)
handle('set-key', async key => {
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
handle('ask', async data => {
  if (active) return { error: 'Дождись предыдущего ответа.' }
  const controller = new AbortController()
  active = controller
  try {
    const key = envKey || (await safeStorage.decryptStringAsync(await fs.readFile(keyFile))).result
    return await ask(data, key, controller.signal)
  } catch {
    return { error: 'Не удалось прочитать ключ. Укажи его заново в настройках.' }
  } finally {
    active = null
  }
})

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
  window.webContents.on('did-start-navigation', () => active?.abort())
  window.on('closed', () => { active?.abort(); window = null })
  window.loadFile(page)
}

app.whenReady().then(() => {
  const enabled = app.isPackaged && ['win32', 'darwin'].includes(process.platform)
  // Squirrel.Mac needs a consistent signing identity across releases.
  const installable = process.platform === 'win32' || require('../package.json').macDeveloperId === 'yes'
  const updates = createUpdates(enabled ? require('electron-updater').autoUpdater : null,
    installable, status => window?.webContents.send('update-status', status))
  handle('updates', () => updates.status())
  handle('check-updates', () => { updates.check() })
  handle('open-release', () => shell.openExternal('https://github.com/AlxVoropaev/batya/releases/latest'))
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, reply) => reply(false))
  session.defaultSession.setPermissionCheckHandler(() => false)
  if (process.platform !== 'darwin') Menu.setApplicationMenu(null)
  createWindow()
  if (enabled) {
    updates.check()
    setInterval(updates.check, 6 * 60 * 60 * 1000).unref()
  }
  app.on('activate', () => { if (!window) createWindow() })
})
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
