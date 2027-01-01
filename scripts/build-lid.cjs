if (process.platform !== 'darwin') return
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')

fs.mkdirSync('build/generated', { recursive: true })
try {
  execFileSync('/usr/bin/clang', [
    '-arch', 'arm64', '-arch', 'x86_64', '-mmacosx-version-min=12.0',
    '-framework', 'IOKit', '-framework', 'CoreFoundation',
    'native/lid-angle.c', '-o', 'build/generated/lid-angle'
  ], { stdio: 'inherit' })
} catch (error) {
  if (process.env.npm_lifecycle_event !== 'prestart') throw error
  console.warn('Не удалось собрать датчик крышки. Калибровка по листу доступна без него.')
}
