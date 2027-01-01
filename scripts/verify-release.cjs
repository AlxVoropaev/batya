const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const yaml = require('js-yaml')
const { version, build } = require('../package.json')

const mac = (process.argv[2] || process.platform) === 'darwin'
const prefix = 'Batya-' + version
const expected = mac
  ? ['x64', 'arm64'].flatMap(arch => ['zip', 'dmg'].map(ext => prefix + '-mac-' + arch + '.' + ext))
  : [prefix + '-win-x64.exe']
const load = name => yaml.load(fs.readFileSync(name, 'utf8'))
function checkFeed(resources) {
  const feed = load(path.join(resources, 'app-update.yml'))
  for (const key of ['provider', 'owner', 'repo']) assert.equal(feed[key], build.publish[key])
}

function checkDiskImage(arch, cpu) {
  const dmg = 'dist/' + prefix + '-mac-' + arch + '.dmg'
  const mount = fs.mkdtempSync(path.join(os.tmpdir(), 'batya-dmg-'))
  let mounted = false
  try {
    execFileSync('hdiutil', ['attach', '-readonly', '-nobrowse', '-verify', '-mountpoint', mount, dmg])
    mounted = true
    const app = path.join(mount, 'Батя.app')
    const binary = path.join(app, 'Contents/MacOS/Батя')
    assert.equal(execFileSync('lipo', ['-archs', binary], { encoding: 'utf8' }).trim(), cpu)
    execFileSync('codesign', ['--verify', '--deep', '--strict', app])
    checkFeed(path.join(app, 'Contents/Resources'))
    assert.equal(fs.readlinkSync(path.join(mount, 'Applications')), '/Applications')
    console.log(dmg, 'verified', cpu)
  } finally {
    if (mounted) execFileSync('hdiutil', ['detach', mount])
    if (fs.existsSync(mount)) fs.rmdirSync(mount)
  }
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
