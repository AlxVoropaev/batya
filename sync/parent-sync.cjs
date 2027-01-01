function createParentSync({ client, store, onError = () => {}, onChange = () => {}, refreshMs = 30000 }) {
  if (!Number.isInteger(refreshMs) || refreshMs < 100) throw new TypeError('Invalid refresh interval')
  let timer = null
  let flushing = null
  let watchers = []
  async function flush() {
    if (flushing) return flushing
    flushing = (async () => {
      for (;;) {
        const items = store.pending(100)
        if (!items.length) break
        for (const entry of items) {
          await client.publishAssignment(entry.assignment)
          store.ack(entry.id)
          onChange()
        }
      }
    })()
    try { await flushing } finally { flushing = null }
  }
  async function reconcile(childId) {
    // Upload first so a delayed snapshot cannot overwrite the newest local revision.
    await flush()
    const [assignments, progress] = await Promise.all([client.listAssignments(childId), client.listProgress()])
    for (const assignment of assignments) store.applyAssignment(assignment)
    for (const item of progress) store.applyProgress(item)
    onChange()
  }
  function start({ childId }) {
    stop()
    watchers = [client.watchAssignments({ childId, onAssignment(value) { store.applyAssignment(value); onChange() }, onError }),
      client.watchProgress(value => { store.applyProgress(value); onChange() }, onError)]
    reconcile(childId).catch(onError)
    timer = setInterval(() => reconcile(childId).catch(onError), refreshMs)
    timer.unref?.()
    return stop
  }
  function stop() {
    clearInterval(timer)
    timer = null
    for (const off of watchers) off()
    watchers = []
  }
  return { start, stop, flush, reconcile }
}
module.exports = { createParentSync }
