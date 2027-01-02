import { spawn } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const desktop = process.argv[2] === 'desktop'
const command = desktop ? 'exec' : process.argv[2] || 'exec'
if (!['exec', 'start'].includes(command) || process.argv.length > 3) {
  throw new Error('Use npm test or npm run emulators')
}
const candidates = [
  process.env.JAVA_HOME,
  '/Applications/Android Studio.app/Contents/jbr/Contents/Home'
].filter(Boolean)
const javaHome = candidates.find(path => existsSync(join(path, 'bin', 'java')))
const env = { ...process.env, CI: 'true', FIREBASE_CLI_DISABLE_TELEMETRY: '1',
  XDG_CONFIG_HOME: join(root, '.config'), FIREBASE_EMULATORS_PATH: join(root, '.cache', 'emulators') }
if (javaHome) {
  env.JAVA_HOME = javaHome
  env.PATH = join(javaHome, 'bin') + delimiter + env.PATH
}
mkdirSync(env.XDG_CONFIG_HOME, { recursive: true })
mkdirSync(env.FIREBASE_EMULATORS_PATH, { recursive: true })
const cli = join(root, 'node_modules', 'firebase-tools', 'lib', 'bin', 'firebase.js')
const args = [cli, `emulators:${command}`, '--project', 'demo-klodik-local',
  '--only', 'auth,firestore', '--config', join(root, 'firebase.json')]
if (command === 'exec') {
  const steps = ['node --test --test-concurrency=1 test/*.test.mjs']
  if (desktop) steps.push('node --test ../sync/test/emulator.cjs', 'node scripts/seed.mjs',
    'cd ..', 'node admin/test-emulator.cjs', 'node test/plan-sync-ui.cjs')
  args.push(steps.join(' && '))
}
const child = spawn(process.execPath, args, { cwd: root, env, stdio: 'inherit' })
child.on('error', () => { console.error('Cannot start local Firebase emulators'); process.exitCode = 1 })
child.on('exit', code => { process.exitCode = code ?? 1 })
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal))
