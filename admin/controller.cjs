const { randomUUID } = require('node:crypto')

const identifier = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value)
const messages = {
  signIn: 'Не удалось войти. Проверь учётную запись и соединение.',
  save: 'Не удалось закончить отправку. Проверь поля и связь. Сохранённое задание остаётся в очереди.',
  bind: 'Не удалось привязать устройство. Проверь его ID и учётную запись.',
  revoke: 'Не удалось отозвать доступ устройства.',
  refresh: 'Стенд пока недоступен. Сохранённые задания остаются на этом Mac.'
}

// Authentication stays in the backend. Tokens never reach its snapshots.
function createController({ createBackend, assignment, delivery, onChange = () => {} }) {
  let backend, stop, stopScreen
  let screenError = ''
  let state = { signedIn: false, familyId: '', childId: '', email: '', assignments: [], error: '', busy: false }
  let serial = Promise.resolve()

  function snapshot() {
    if (backend) {
      const progress = backend.store.listProgress()
      const pending = backend.store.pending(10000)
      state.assignments = backend.store.listAssignments().filter(a => a.childId === state.childId).map(a => {
        const latest = progress.filter(p => p.assignmentId === a.id && p.version === a.version)
          .sort((a, b) => b.attemptNo - a.attemptNo)[0] || null
        const queued = pending.some(item => (item.assignment || item.payload || item).id === a.id &&
          (item.assignment || item.payload || item).version === a.version)
        return { ...a, delivery: delivery(a, latest, !queued), progress: latest }
      }).sort((a, b) => a.title.localeCompare(b.title, 'ru'))
      if (backend.screen) state.screen = { ...backend.screen.summary(state.childId), error: screenError }
    }
    return structuredClone(state)
  }
  function emit() { onChange(snapshot()) }
  function failure() { state.error = messages.refresh; emit() }

  async function close() {
    stop?.()
    stop = undefined
    stopScreen?.()
    stopScreen = undefined
    try { await backend?.client.close() }
    finally { backend?.store.close(); backend?.screen?.close(); backend = undefined }
  }
  async function refreshScreen() {
    if (!backend?.screen || !backend.client.listScreenTime) return
    try {
      const rows = await backend.client.listScreenTime(state.childId)
      backend.screen.applyRows(state.childId, rows)
      screenError = ''
    } catch { screenError = 'Не удалось обновить экранное время. Показываем последнее полученное.' }
    emit()
  }
  const methods = {
    async signIn(input) {
      if (!input || !identifier(input.familyId) || !identifier(input.childId) ||
          typeof input.email !== 'string' || input.email.length > 254 || !input.email.includes('@') ||
          typeof input.password !== 'string' || input.password.length > 256 || !input.password) {
        throw Error('input')
      }
      await close()
      state = { signedIn: false, familyId: '', childId: '', email: '', assignments: [], error: '', busy: true }
      const candidate = await createBackend({ familyId: input.familyId, onChange: emit, onError: failure })
      try {
        await candidate.client.signIn(input.email, input.password)
        await candidate.sync.reconcile(input.childId)
        backend = candidate
        state = { ...state, signedIn: true, familyId: input.familyId, childId: input.childId, email: input.email }
        stop = candidate.sync.start({ childId: input.childId })
        screenError = ''
        await refreshScreen()
        if (candidate.screen && candidate.client.watchScreenTime) {
          stopScreen = candidate.client.watchScreenTime({ childId: input.childId,
            onRows(rows) {
              try { candidate.screen.applyRows(input.childId, rows); screenError = '' }
              catch { screenError = 'Данные экранного времени пока недоступны.' }
              emit()
            },
            onError() { screenError = 'Не удалось обновить экранное время. Показываем последнее полученное.'; emit() }
          })
        }
      } catch (error) {
        stop?.(); stop = undefined
        stopScreen?.(); stopScreen = undefined
        await candidate.client.close()
        candidate.store.close()
        candidate.screen?.close()
        if (backend === candidate) backend = undefined
        state = { signedIn: false, familyId: '', childId: '', email: '', assignments: [], error: '', busy: true }
        throw error
      }
    },
    async signOut() {
      await close()
      screenError = ''
      state = { signedIn: false, familyId: '', childId: '', email: '', assignments: [], error: '', busy: false }
    },
    async save(input) {
      if (!backend || !input || typeof input.title !== 'string' || typeof input.text !== 'string') throw Error('input')
      const old = input.id ? backend.store.listAssignments().find(a => a.id === input.id && a.childId === state.childId) : null
      if (input.id && !old) throw Error('input')
      const raw = assignment({
        id: old?.id || randomUUID(), childId: state.childId, source: 'parent', version: (old?.version || 0) + 1,
        title: input.title.trim(), text: input.text.trim(), dueAt: input.dueAt || null,
        cancelled: old?.cancelled || false,
        ...(input.kind === 'reading' ? { kind: 'reading', questions: input.questions } : {})
      })
      backend.store.queueAssignment(raw)
      emit()
      try { await backend.sync.flush() }
      catch { state.error = 'Задание сохранено на Mac. Отправим его, когда связь восстановится.' }
    },
    async cancel(input) {
      if (!backend || !identifier(input?.id)) throw Error('input')
      const old = backend.store.listAssignments().find(a => a.id === input.id && a.childId === state.childId)
      if (!old || old.cancelled) throw Error('input')
      backend.store.queueAssignment(assignment({ ...old, version: old.version + 1, cancelled: true }))
      emit()
      try { await backend.sync.flush() }
      catch { state.error = 'Отмена сохранена на Mac. Передадим её, когда связь восстановится.' }
    },
    async refresh() {
      if (!backend) throw Error('input')
      await Promise.all([
        (async () => { await backend.sync.reconcile(state.childId); await backend.sync.flush() })(),
        refreshScreen()
      ])
    },
    async bind(input) {
      if (!backend || !identifier(input?.id) || !identifier(input?.serviceUid)) throw Error('input')
      await backend.client.bindDevice({ id: input.id, serviceUid: input.serviceUid, childIds: [state.childId] })
    },
    async revoke(input) {
      if (!backend || !identifier(input?.id)) throw Error('input')
      await backend.client.revokeDevice(input.id)
    }
  }

  return {
    snapshot,
    command(method, input) {
      if (!Object.hasOwn(methods, method)) return Promise.resolve({ ok: false, error: 'Действие недоступно.' })
      const run = async () => {
        state.busy = true
        state.error = ''
        emit()
        let ok = true
        try { await methods[method](input) }
        catch { ok = false; state.error = messages[method === 'cancel' ? 'save' : method] || 'Проверь поля формы.' }
        state.busy = false
        emit()
        return { ok, state: snapshot() }
      }
      serial = serial.then(run, run)
      return serial
    },
    close
  }
}

module.exports = { createController }
