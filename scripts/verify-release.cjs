const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const yaml = require('js-yaml')
const { version, build, productName } = require('../package.json')

const adminOnly = process.argv.includes('--admin-only')
const mac = (adminOnly ? process.platform : process.argv[2] || process.platform) === 'darwin'
if (adminOnly && !mac) throw Error('Admin DMG verification requires macOS')
const prefix = 'Klodik-' + version
const expected = mac
  ? ['x64', 'arm64'].flatMap(arch => ['zip', 'dmg'].map(ext => prefix + '-mac-' + arch + '.' + ext))
  : [prefix + '-win-x64.exe']
const load = name => yaml.load(fs.readFileSync(name, 'utf8'))
function checkFeed(resources) {
  const feed = load(path.join(resources, 'app-update.yml'))
  for (const key of ['provider', 'owner', 'repo']) assert.equal(feed[key], build.publish[key])
}

function checkDiskImage(arch, cpu, admin = false) {
  const product = admin ? require('../build/admin.cjs') : { appId: build.appId, productName }
  const base = admin ? 'dist/admin/Klodik-Admin-' + version : 'dist/' + prefix
  const dmg = base + '-mac-' + arch + '.dmg'
  const mount = fs.mkdtempSync(path.join(os.tmpdir(), 'klodik-dmg-'))
  let mounted = false
  try {
    execFileSync('hdiutil', ['attach', '-readonly', '-nobrowse', '-verify', '-mountpoint', mount, dmg])
    mounted = true
    const app = path.join(mount, product.productName + '.app')
    const binary = path.join(app, 'Contents/MacOS', product.productName)
    const field = key => execFileSync('plutil', ['-extract', key, 'raw', path.join(app, 'Contents/Info.plist')], { encoding: 'utf8' }).trim()
    assert.equal(field('CFBundleIdentifier'), product.appId)
    assert.equal(field('CFBundleShortVersionString'), version)
    assert.equal(execFileSync('lipo', ['-archs', binary], { encoding: 'utf8' }).trim(), cpu)
    execFileSync('codesign', ['--verify', '--deep', '--strict', app])
    const resources = path.join(app, 'Contents/Resources')
    if (admin) {
      assert.ok(!fs.existsSync(path.join(resources, 'app-update.yml')))
      const archive = path.join(resources, 'app.asar')
      const asar = require('@electron/asar')
      const entries = asar.listPackage(archive)
      assert.equal(JSON.parse(asar.extractFile(archive, 'package.json')).main, 'admin/main.cjs')
      for (const file of ['/admin/main.cjs', '/service/examples.mjs', '/sync/client.cjs',
        '/node_modules/firebase/package.json', '/node_modules/@fontsource-variable/manrope/index.css']) {
        assert.ok(entries.includes(file), 'Missing ' + file)
      }
      assert.ok(!entries.some(file => /^\/(app\/|admin\/test-)|\/(parent|service)\.json$|\.sqlite$/.test(file)))
    } else {
      checkFeed(resources)
    }
    assert.equal(fs.readlinkSync(path.join(mount, 'Applications')), '/Applications')
    console.log(dmg, 'verified', cpu)
  } finally {
    if (mounted) execFileSync('hdiutil', ['detach', mount])
    if (fs.existsSync(mount)) fs.rmdirSync(mount)
  }
}

if (mac) {
  checkDiskImage('x64', 'x86_64', true)
  checkDiskImage('arm64', 'arm64', true)
  if (adminOnly) process.exit(0)
}

const info = load(mac ? 'dist/latest-mac.yml' : 'dist/latest.yml')
assert.equal(info.version, version)
assert.deepEqual(info.files.map(file => file.url).sort(), expected.sort())
assert.equal(info.path, info.files[0].url)
assert.equal(info.sha512, info.files[0].sha512)
if (mac) assert.ok(info.path.endsWith('.zip'))
for (const file of info.files) {
  const name = 'dist/' + file.url
  assert.ok(fs.statSync(name + '.blockmap').size > 0)
  assert.equal(file.size, fs.statSync(name).size)
  assert.equal(file.sha512, createHash('sha512').update(fs.readFileSync(name)).digest('base64'))
  console.log(file.url, 'matches release manifest')
}
if (mac) {
  checkDiskImage('x64', 'x86_64')
  checkDiskImage('arm64', 'arm64')
} else {
  checkFeed('dist/win-unpacked/resources')
}
