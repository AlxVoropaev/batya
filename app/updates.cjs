function createUpdates(updater, installable, notify) {
  let state = updater ? 'idle' : 'development'
  let version
  function change(status, nextVersion) {
    state = status
    version = nextVersion
    notify({ state, version })
  }

  async function check() {
    if (!updater || ['checking', 'downloading', 'ready'].includes(state)) return
    change('checking')
    try {
      const result = await updater.checkForUpdates()
      if (!result) return change('error')
      if (result.downloadPromise) await result.downloadPromise
    } catch {
      change('error')
    }
  }

  if (updater) {
    updater.logger = null
    updater.allowPrerelease = false
    updater.allowDowngrade = false
    updater.autoDownload = installable
    updater.autoInstallOnAppQuit = installable
    updater.on('error', () => change('error'))
    updater.on('update-not-available', () => change('current'))
    updater.on('update-available', info => change(installable ? 'downloading' : 'manual', info.version))
    updater.on('update-downloaded', info => change('ready', info.version))
  }

  return { check, status: () => ({ state, version }) }
}

module.exports = { createUpdates }
