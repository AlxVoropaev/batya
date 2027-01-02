'use strict'
// Build a local service runtime from reviewed sources and explicitly supplied
// Windows binaries. No downloads, global installation or account access.
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { builtinModules } = require('node:module')

const builtins = new Set(builtinModules.map(name => name.replace(/^node:/, '')))
const repository = path.resolve(__dirname, '..')
const digest = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')

function peX64(file) {
  const fd = fs.openSync(file, 'r')
  try {
    const header = Buffer.alloc(64)
    if (fs.readSync(fd, header, 0, 64, 0) !== 64 || header.toString('ascii', 0, 2) !== 'MZ') throw Error('Expected a Windows executable')
    const offset = header.readUInt32LE(60)
    const pe = Buffer.alloc(26)
    if (fs.readSync(fd, pe, 0, 26, offset) !== 26 || pe.toString('ascii', 0, 4) !== 'PE\0\0' || pe.readUInt16LE(4) !== 0x8664 || pe.readUInt16LE(24) !== 0x20b) throw Error('Expected a Windows x64 executable')
  } finally { fs.closeSync(fd) }
}
function inside(root, file) {
  const relative = path.relative(root, file)
  if (!relative || relative.startsWith('..' + path.sep) || relative === '..' || path.isAbsolute(relative)) throw Error('Source must be within its root')
  return relative
}
function regular(file) {
  if (!fs.lstatSync(file).isFile()) throw Error('Expected a regular file')
}
function collectRuntime(root = repository) {
  const files = new Set()
  function visit(file) {
    const relative = inside(root, file)
    regular(file)
    if (files.has(relative)) return
    files.add(relative)
    const source = fs.readFileSync(file, 'utf8')
    const literal = [...source.matchAll(/\brequire\(\s*['"]([^'"]+)['"]\s*\)/g)]
    if (literal.length !== [...source.matchAll(/\brequire\s*\(/g)].length) throw Error('A runtime module uses a dynamic require; review bundling before continuing')
    for (const [, target] of literal) {
      if (target.startsWith('.')) visit(path.resolve(path.dirname(file), target))
      else if (!builtins.has(target.replace(/^node:/, ''))) throw Error('External runtime dependency requires explicit packaging')
    }
    if (/\bimport\s*(?:\(|[^;\n]*\bfrom\s*["'])/.test(source)) throw Error('Review ESM imports before bundling')
  }
  visit(path.join(root, 'service/worker.cjs'))
  const policy = path.join(root, 'app/KLODIK.md')
  regular(policy)
  files.add(inside(root, policy))
  return [...files].sort()
}
function listFiles(root, prefix = '') {
  return fs.readdirSync(path.join(root, prefix), { withFileTypes: true }).flatMap(item => {
    const relative = path.join(prefix, item.name)
    if (item.isDirectory()) return listFiles(root, relative)
    if (!item.isFile()) throw Error('Bundle source contains a link or unsupported file')
    return [relative]
  })
}
function buildBundle({ nodeExe, hostDir, output, nodeSha256, root = repository }) {
  for (const value of [nodeExe, hostDir, output]) if (!path.isAbsolute(value)) throw Error('All build paths must be absolute')
  regular(nodeExe)
  peX64(nodeExe)
  const actualHash = digest(nodeExe)
  if (nodeSha256 && !/^[a-f0-9]{64}$/i.test(nodeSha256)) throw Error('Invalid expected Node hash')
  if (nodeSha256 && actualHash !== nodeSha256.toLowerCase()) throw Error('Node hash mismatch')
  for (const file of ['Klodik.Service.exe', 'Klodik.Service.deps.json', 'Klodik.Service.runtimeconfig.json']) regular(path.join(hostDir, file))
  peX64(path.join(hostDir, 'Klodik.Service.exe'))
  const runtime = collectRuntime(root)
  const hostFiles = listFiles(hostDir).filter(file => !file.endsWith('.pdb'))
  if (fs.existsSync(output)) throw Error('Output already exists; choose an empty destination')
  const temporary = output + '.building-' + crypto.randomBytes(6).toString('hex')
  fs.mkdirSync(temporary, { recursive: false, mode: 0o700 })
  function copy(source, relative) {
    const target = path.join(temporary, relative)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL)
  }
  try {
    copy(nodeExe, 'node.exe')
    for (const file of hostFiles) copy(path.join(hostDir, file), path.join('host', file))
    for (const file of runtime) copy(path.join(root, file), file)
    copy(path.join(__dirname, 'Install-Service.ps1'), 'Install-Service.ps1')
    fs.writeFileSync(path.join(temporary, 'BUNDLE.md'), '# Локальный пакет службы Клодика\n\nПакет содержит хост службы, Node x64 и зависимости текущего worker. Ключей и конфигурации семьи в пакете нет. Перед установкой взрослый проверяет контрольные суммы и файлы. На Windows проверить `node.exe --version` (нужен Node 22.13 или новее с node:sqlite), затем выполнить отдельно проверенную процедуру Install-Service.ps1. Сборка не устанавливает службу.\n\nПодключение Firestore в рабочем worker следует проверять отдельно от локального плана. Автономная x64 сборка хоста не подтверждает работоспособность SCM и прав канала на Windows.\n')
    const files = listFiles(temporary).sort().map(file => ({ path: file.split(path.sep).join('/'), sha256: digest(path.join(temporary, file)) }))
    fs.writeFileSync(path.join(temporary, 'manifest.json'), JSON.stringify({ format: 1, target: 'win-x64', nodeSha256: actualHash, files }, null, 2) + '\n')
    fs.renameSync(temporary, output)
    return { target: 'win-x64', files: files.length, nodeSha256: actualHash }
  } catch (error) {
    fs.rmSync(temporary, { recursive: true, force: true })
    throw error
  }
}
if (require.main === module) {
  const args = process.argv.slice(2)
  const allowed = new Set(['--node-exe', '--host-dir', '--out', '--node-sha256'])
  const values = {}
  try {
    for (let i = 0; i < args.length; i += 2) {
      if (!allowed.has(args[i]) || !args[i + 1] || values[args[i]]) throw Error('Invalid build arguments')
      values[args[i]] = args[i + 1]
    }
    const result = buildBundle({ nodeExe: values['--node-exe'], hostDir: values['--host-dir'], output: values['--out'], nodeSha256: values['--node-sha256'] })
    console.log(JSON.stringify(result))
  } catch (error) { console.error(error.message); process.exitCode = 1 }
}
module.exports = { collectRuntime, buildBundle, peX64 }
