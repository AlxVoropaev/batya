'use strict'
// Stdin/stdout are private to the Windows host. Stdout carries JSON lines only.
const fs = require('node:fs')
const path = require('node:path')
const { createInterface } = require('node:readline')
const { openStore } = require('./store.cjs')
const { identifier } = require('./model.cjs')
const { createEngine } = require('./engine.cjs')
const { serviceTutor } = require('./tutor.cjs')
const { transcribe } = require('../app/transcribe.cjs')

async function serve(input, output, dispatch) {
  const lines = createInterface({ input, crlfDelay: Infinity })
  const pending = new Set()
  async function handle(line) {
    const reply = {}
    try {
      const request = JSON.parse(line)
      reply.id = identifier(request.id)
      if (!/^S-1-5-21-(?:\d+-){3}\d+$/.test(request.callerSid)) throw Error('Invalid caller')
      reply.callerSid = request.callerSid
      reply.result = await dispatch(request)
    } catch {
      reply.error = { code: 'request_rejected' }
    }
    output.write(JSON.stringify(reply) + '\n')
  }
  for await (const line of lines) {
    // A stop must be able to arrive while ask is waiting for the model.
    const task = handle(line)
    pending.add(task)
    task.finally(() => pending.delete(task))
  }
  await Promise.all(pending)
}

async function main(env) {
  const dir = env.KLODIK_DATA_DIR
  const childId = identifier(env.KLODIK_CHILD_ID)
  const deviceId = identifier(env.KLODIK_DEVICE_ID)
  const dailyLimit = Number(env.KLODIK_DAILY_REQUEST_LIMIT)
  if (!path.isAbsolute(dir) || !Number.isSafeInteger(dailyLimit) || dailyLimit < 1) throw Error('Config')
  const store = openStore(path.join(dir, 'plan.sqlite'), { deviceId, childId })
  try {
    let tutor, dictate
    try {
      const key = fs.readFileSync(env.KLODIK_OPENAI_KEY_FILE, 'utf8').trim()
      tutor = serviceTutor({ key, model: env.KLODIK_MODEL })
      dictate = (audio, signal) => transcribe(audio, key, signal, { fetch })
    } catch { /* The plan must remain readable without a key. */ }
    await serve(process.stdin, process.stdout, createEngine({ store, childId, tutor, dictate, dailyLimit }))
  } finally { store.close() }
}
if (require.main === module) main(process.env).catch(() => { process.exitCode = 1 })
module.exports = { serve }
