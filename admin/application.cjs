const { app, BrowserWindow, ipcMain, session, Menu } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { createHash } = require('node:crypto')
const { pathToFileURL } = require('node:url')
const { createController } = require('./controller.cjs')

async function desktopBackend({ familyId, onChange, onError, profile, cloud }) {
  const { createEmulatorClient, createCloudClient } = require('../sync/client.cjs')
  const { openParentStore } = require('../sync/parent-store.cjs')
  const { createParentSync } = require('../sync/parent-sync.cjs')
  const { openScreenStore } = require('./screen-store.cjs')
  const client = cloud ? createCloudClient(cloud) : createEmulatorClient({ familyId })
  const filename = createHash('sha256').update(familyId).digest('hex') + '.sqlite'
  const store = openParentStore(path.join(profile, filename))
  const screen = openScreenStore(path.join(profile, filename + '.screen.sqlite'))
  const sync = createParentSync({ client, store, onChange, onError })
  return { client, store, sync, screen }
}

function start({ backendFactory = desktopBackend, profile, model } = {}) {
  let cloud
  if (backendFactory === desktopBackend) {
    const { cloudDir, readIdentity } = require('../sync/cloud.cjs')
    // A Finder launch can use only the separately provisioned test profile.
    const project = app.isPackaged ? 'batya-test-6f738375' : process.env.BATYA_CLOUD_PROJECT
    if (project && (!app.isPackaged || fs.existsSync(path.join(cloudDir(project), 'parent.json')))) {
      cloud = readIdentity('parent', project)
    }
  }
  const name = cloud ? 'batya-admin-cloud-' + cloud.projectId : 'batya-admin-local'
  const data = profile || path.join(os.homedir(), 'Library', 'Application Support', name)
  fs.mkdirSync(data, { recursive: true, mode: 0o700 })
  app.setPath('userData', data)
  app.setName('Батя · Админка')
  const page = path.join(__dirname, 'index.html')
  const pageURL = pathToFileURL(page).href
  let window, controller

  function trusted(event) {
    return event.senderFrame && event.senderFrame === window?.webContents.mainFrame && event.senderFrame.url === pageURL
  }
  ipcMain.handle('admin:snapshot', event => {
    if (!trusted(event)) throw Error('Forbidden')
    return { ...controller.snapshot(), cloudProject: cloud?.projectId }
  })
  ipcMain.handle('admin:command', (event, name, input) => {
    if (!trusted(event)) throw Error('Forbidden')
    // Test credentials stay in the main process. The renderer cannot select
    // the authenticated family or redirect the SDK to another cloud project.
    if (cloud && name === 'signIn') {
      const { familyId, childId, email, password } = cloud
      return controller.command(name, { familyId, childId, email, password })
    }
    return controller.command(name, input)
  })
  app.whenReady().then(() => {
    const domain = model || require('../service/model.cjs')
    controller = createController({
      createBackend: options => backendFactory({ ...options, profile: data, cloud }),
      assignment: domain.assignment,
      delivery: domain.delivery,
      onChange: state => { if (!window?.isDestroyed()) window?.webContents.send('admin:state', state) }
    })
    Menu.setApplicationMenu(null)
    window = new BrowserWindow({
      width: 1100, height: 800, minWidth: 700, minHeight: 580, backgroundColor: '#fffefc',
      webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false }
    })
    session.defaultSession.setPermissionRequestHandler((_, __, callback) => callback(false))
    session.defaultSession.setPermissionCheckHandler(() => false)
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.webContents.on('will-navigate', event => event.preventDefault())
    window.on('closed', () => { window = null })
    window.loadFile(page)
  }).catch(() => {
    console.error('Не удалось запустить локальную админку. Проверь инструкции admin/README.md.')
    app.exit(1)
  })
  app.on('window-all-closed', () => app.quit())
  let closing = false
  app.on('before-quit', event => {
    if (closing || !controller) return
    event.preventDefault()
    closing = true
    controller.close().catch(() => {}).finally(() => app.quit())
  })
}

module.exports = { start }
