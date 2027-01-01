function createServiceSync({ client, store, childId, onError = () => {}, onChange = () => {}, refreshMs = 30000 }) {
  if (!Number.isInteger(refreshMs) || refreshMs < 100) throw new TypeError('Invalid refresh interval')
  let timer = null
  let flushing = null
  let stopWatch = null
  let stopped = true
  let work = Promise.resolve()
  let reconciling = null
  function enqueue(task) {
    const next = work.then(task)
    work = next.catch(onError)
    return next
  }
  async function flush() {
    if (flushing) return flushing
    flushing = (async () => {
      // Entries remain durable until each individual write is confirmed.
      for (;;) {
        const items = store.pending(100)
        if (!items.length) break
        for (const entry of items) {
          await client.publishProgress(entry.progress)
          store.ack(entry.id)
          onChange()
        }
      }
    })()
    try { await flushing } finally { flushing = null }
  }
  async function reconcile() {
    const items = await client.listAssignments(childId)
    for (const item of items) store.applyAssignment(item)
    onChange()
    await flush()
  }
  function requestReconcile() {
    // One slow request must not accumulate one queued refresh per timer tick.
    if (reconciling) return reconciling
    const task = enqueue(reconcile)
    reconciling = task.finally(() => { reconciling = null })
    return reconciling
  }
  function observe() {
    if (stopWatch) stopWatch()
    stopWatch = client.watchAssignments({ childId,
      onAssignment(item) { enqueue(async () => { store.applyAssignment(item); onChange(); await flush() }).catch(() => {}) },
      onError
    })
  }
  function start() {
    if (!stopped) return stop
    stopped = false
    observe()
    requestReconcile().catch(() => {})
    timer = setInterval(() => requestReconcile().catch(() => {}), refreshMs)
    timer.unref?.()
    return stop
  }
  async function resume() {
    if (stopped) return false
    observe()
    await requestReconcile()
    return true
  }
  function stop() {
    stopped = true
    clearInterval(timer)
    timer = null
    if (stopWatch) stopWatch()
    stopWatch = null
  }
  return { start, stop, resume, reconcile: requestReconcile, flush, idle: () => work }
}
module.exports = { createServiceSync }
