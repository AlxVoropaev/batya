const { version, devDependencies } = require('../package.json')

// Use sync's locked Firebase dependencies without adding them to the child app.
module.exports = {
  appId: 'app.klodik.admin',
  productName: 'Клодик · Админка',
  electronVersion: devDependencies.electron,
  directories: { app: 'sync', output: 'dist/admin' },
  extraMetadata: { name: 'klodik-admin', version, main: 'admin/main.cjs' },
  files: [
    'package.json',
    { from: '.', to: 'sync', filter: ['client.cjs', 'cloud.cjs', 'parent-store.cjs', 'parent-sync.cjs', 'screen-time.cjs'] },
    { from: '../admin', to: 'admin', filter: ['main.cjs', 'application.cjs', 'controller.cjs', 'screen-store.cjs', 'preload.cjs', 'index.html', 'style.css', 'ui.js'] },
    { from: '../service', to: 'service', filter: ['model.cjs', 'examples.mjs'] },
    { from: '../integrations/family-safety', to: 'integrations/family-safety', filter: ['reader.cjs'] },
    { from: '../node_modules/@fontsource-variable/manrope', to: 'node_modules/@fontsource-variable/manrope', filter: ['index.css', 'files/*.woff2', 'LICENSE'] }
  ],
  artifactName: 'Klodik-Admin-${version}-mac-${arch}.${ext}',
  mac: {
    target: 'dmg',
    entitlements: 'build/entitlements.admin.plist',
    category: 'public.app-category.education',
    ...(process.env.CSC_LINK ? {} : { identity: '-' })
  },
  forceCodeSigning: Boolean(process.env.CSC_LINK),
  dmg: { title: 'Klodik Admin ${version} ${arch}', writeUpdateInfo: false },
  publish: null
}
