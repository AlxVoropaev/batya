const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const crypto = require('node:crypto')
const { spawnSync } = require('node:child_process')
const { collectRuntime, buildBundle } = require('../build-bundle.cjs')
const root = path.resolve(__dirname, '../..')
function fixturePE() {
  const binary = Buffer.alloc(128)
  binary.write('MZ')
  binary.writeUInt32LE(64, 60)
  binary.write('PE\0\0', 64)
  binary.writeUInt16LE(0x8664, 68)
  binary.writeUInt16LE(0x20b, 88)
  return binary
}
function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'klodik-bundle-'))
  const hostDir = path.join(dir, 'host')
  fs.mkdirSync(hostDir)
  fs.writeFileSync(path.join(hostDir, 'Klodik.Service.exe'), fixturePE())
  for (const file of ['Klodik.Service.runtimeconfig.json', 'Klodik.Service.deps.json']) fs.writeFileSync(path.join(hostDir, file), '{}')
  const nodeExe = path.join(dir, 'node.exe')
  fs.writeFileSync(nodeExe, fixturePE())
  return { dir, hostDir, nodeExe, output: path.join(dir, 'bundle') }
}
test('bundle is complete for the real worker and rejects unsafe input', () => {
  const input = setup()
  try {
    const runtime = collectRuntime().map(file => file.split(path.sep).join('/'))
    for (const file of ['service/worker.cjs', 'service/store.cjs', 'service/tutor.cjs', 'app/tutor.cjs', 'app/subjects.mjs', 'app/KLODIK.md']) assert.ok(runtime.includes(file), file)
    assert.throws(() => buildBundle({ ...input, nodeSha256: '0'.repeat(64) }), /hash mismatch/)
    const result = buildBundle(input)
    assert.equal(result.target, 'win-x64')
    const manifest = JSON.parse(fs.readFileSync(path.join(input.output, 'manifest.json')))
    for (const file of manifest.files) assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(input.output, file.path))).digest('hex'), file.sha256)
    assert.throws(() => buildBundle(input), /already exists/)
    const data = path.join(input.dir, 'data')
    fs.mkdirSync(data)
    const request = id => JSON.stringify({ id, callerSid: 'S-1-5-21-1-2-3-1001', childId: 'student', operation: 'plan.list', payload: {} }) + '\n'
    const run = spawnSync(process.execPath, [path.join(input.output, 'service/worker.cjs')], {
      input: request('one') + request('two'), encoding: 'utf8', timeout: 10000,
      env: { ...process.env, KLODIK_DATA_DIR: data, KLODIK_DEVICE_ID: 'laptop', KLODIK_CHILD_ID: 'student', KLODIK_DAILY_REQUEST_LIMIT: '5', KLODIK_OPENAI_KEY_FILE: path.join(input.dir, 'not-a-key') }
    })
    assert.equal(run.status, 0, run.stderr)
    const replies = run.stdout.trim().split('\n').map(line => JSON.parse(line))
    assert.equal(replies.length, 2)
    assert.deepEqual(replies.map(r => [r.id, r.callerSid, r.result]), [['one', 'S-1-5-21-1-2-3-1001', []], ['two', 'S-1-5-21-1-2-3-1001', []]])
  } finally { fs.rmSync(input.dir, { recursive: true, force: true }) }
})
test('bundle refuses a non-Windows Node binary', () => {
  const input = setup()
  try {
    fs.writeFileSync(input.nodeExe, 'not a Windows executable')
    assert.throws(() => buildBundle(input), /Windows executable/)
    assert.equal(fs.existsSync(input.output), false)
  } finally { fs.rmSync(input.dir, { recursive: true, force: true }) }
})
