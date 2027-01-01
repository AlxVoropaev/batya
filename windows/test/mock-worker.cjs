const readline = require('node:readline')
const requests = new Map()
const send = (req, result) => process.stdout.write(JSON.stringify({ id: req.id, callerSid: req.callerSid, result }) + '\n')
readline.createInterface({ input: process.stdin }).on('line', line => {
  const req = JSON.parse(line)
  const key = req.callerSid + ':' + req.id
  if (req.operation === 'ask') {
    requests.set(key, req)
  } else if (req.operation === 'stop') {
    const pending = requests.get(req.callerSid + ':' + req.payload.requestId)
    send(req, { stopped: Boolean(pending) })
    if (pending) { requests.delete(req.callerSid + ':' + pending.id); send(pending, { cancelled: true }) }
  } else {
    send(req, { childId: req.childId })
  }
})
