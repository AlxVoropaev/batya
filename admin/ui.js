import { exercise, reading as story } from '../service/examples.mjs'

const $ = selector => document.querySelector(selector)
let state = { signedIn: false, assignments: [], busy: false }
let cancelling

function node(tag, className, text) {
  const element = document.createElement(tag)
  if (className) element.className = className
  if (text != null) element.textContent = text
  return element
}
function date(value) {
  return value ? new Date(value).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) : 'Без срока'
}
function duration(ms) {
  if (!Number.isSafeInteger(ms) || ms < 0) return null
  const minutes = Math.floor(ms / 60000)
  return Math.floor(minutes / 60) + ':' + String(minutes % 60).padStart(2, '0')
}
function screenDate(value) {
  return new Date(value).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })
}
function renderScreen(screen) {
  $('#screenError').hidden = !screen?.error
  $('#screenError').textContent = screen?.error || ''
  $('#screenRows').replaceChildren()
  const names = { study: 'Учёба', games: 'Игры', developer: 'Разработчик' }
  const profiles = screen?.profiles || ['study', 'games'].map(profileId => ({ profileId }))
  function amount(cell, value, week = false) {
    const formatted = duration(value?.ms)
    cell.append(node('strong', '', formatted || (week ? 'Нет полного итога' : 'Нет данных')))
    if (formatted && value.stale) cell.append(node('span', 'screen-note stale', 'Устарело'))
    if (!formatted && week) cell.append(node('span', 'screen-note', 'Есть пропуски'))
  }
  function makeRow(name, profile, total = false) {
    const tr = node('tr', total ? 'screen-total' : '')
    tr.append(node('th', '', name))
    tr.firstChild.scope = 'row'
    const today = node('td', 'screen-today')
    const week = node('td', 'screen-week')
    amount(today, profile?.today)
    amount(week, profile?.week, true)
    const source = node('td', 'screen-polled')
    source.append(node('span', '', total ? 'По профилям выше' : profile?.today?.polledAt ? screenDate(profile.today.polledAt) : 'Нет данных'))
    if (!total && profile?.today?.polledAt) source.append(node('span', 'screen-note', 'Время источника'))
    tr.append(today, week, source)
    $('#screenRows').append(tr)
  }
  for (const profile of profiles) makeRow(names[profile.profileId] || profile.profileId, profile)
  makeRow('Всего', screen, true)
  $('#screenSource').textContent = screen?.lastSourcePoll ? 'Последний опрос Microsoft — ' + screenDate(screen.lastSourcePoll) : 'Опрос Microsoft — пока нет данных.'
  $('#screenSync').textContent = screen?.lastSyncedAt ? 'Сводка получена на Mac — ' + screenDate(screen.lastSyncedAt) : 'Сводка ещё не получена на Mac.'
}
function edit(item) {
  $('#assignmentId').value = item?.id || ''
  $('#editorTitle').textContent = item ? 'Изменить задание' : 'Новое задание'
  $('#title').value = item?.title || ''
  $('#text').value = item?.text || ''
  $('#kind').value = item?.kind === 'reading' ? 'reading' : 'task'
  $('#questionOne').value = item?.questions?.[0] || ''
  $('#questionTwo').value = item?.questions?.[1] || ''
  readingMode()
  const when = item?.dueAt ? new Date(item.dueAt) : null
  $('#dueAt').value = when ? new Date(when.getTime() - when.getTimezoneOffset() * 60000).toISOString().slice(0, 16) : ''
  $('#editor').showModal()
  $('#title').focus()
}
function render(next) {
  state = next
  $('#login').hidden = state.signedIn
  $('#workspace').hidden = !state.signedIn
  $('#signOut').hidden = !state.signedIn
  $('#notice').hidden = !state.error
  $('#notice').textContent = state.error
  document.body.setAttribute('aria-busy', String(state.busy))
  for (const button of document.querySelectorAll('button')) button.disabled = state.busy
  $('#identity').textContent = `${state.familyId} · ${state.childId}`
  $('#empty').hidden = state.assignments.length > 0
  renderScreen(state.screen)
  const list = $('#assignments')
  list.replaceChildren()
  for (const item of state.assignments) {
    const card = node('article', 'assignment' + (item.cancelled ? ' cancelled' : ''))
    card.dataset.id = item.id
    const top = node('div', 'assignment-top')
    top.append(node('h2', '', item.title))
    const badge = node('span', 'badge' + (item.delivery === 'Проверено' ? ' checked' : item.delivery === 'Получено' ? ' received' : ''), item.delivery)
    top.append(badge)
    const meta = node('div', 'meta')
    meta.append(node('span', 'version', `Версия ${item.version}`), node('span', '', date(item.dueAt)))
    if (item.cancelled) meta.append(node('span', '', 'Отменено'))
    if (item.kind === 'reading') meta.append(node('span', '', 'Чтение · два вопроса'))
    if (item.progress?.attemptNo > 0) {
      const result = item.progress.outcome === 'passed' ? 'Проверка пройдена' : 'Нужна ещё попытка'
      meta.append(node('span', 'result', `${result} · попытка ${item.progress.attemptNo}`))
    }
    card.append(top, node('p', 'assignment-text', item.text), meta)
    if (!item.cancelled) {
      const actions = node('div', 'item-actions')
      const change = node('button', '', 'Изменить')
      change.disabled = state.busy
      change.onclick = () => edit(item)
      const cancel = node('button', '', 'Отменить задание')
      cancel.disabled = state.busy
      cancel.onclick = () => { cancelling = item.id; $('#cancelDialog').showModal() }
      actions.append(change, cancel)
      card.append(actions)
    }
    list.append(card)
  }
}
async function action(method, input) {
  try {
    const response = await window.klodikAdmin[method](input)
    if (response.state) render(response.state)
    return response.ok
  } catch {
    render({ ...state, busy: false, error: 'Действие пока недоступно. Попробуй ещё раз.' })
    return false
  }
}
$('#loginForm').onsubmit = async event => {
  event.preventDefault()
  const input = Object.fromEntries(new FormData(event.currentTarget))
  const ok = await action('signIn', input)
  if (ok) $('#password').value = ''
}
$('#signOut').onclick = () => action('signOut')
$('#refresh').onclick = () => action('refresh')
$('#newAssignment').onclick = $('#emptyNew').onclick = () => edit()
$('#devicesButton').onclick = () => $('#devices').showModal()
function readingMode() {
  const reading = $('#kind').value === 'reading'
  $('#readingQuestions').hidden = !reading
  $('#demoTask').textContent = 'Пример «' + (reading ? story : exercise).title + '»'
  $('#questionTwo').setCustomValidity('')
  $('#textLabel').textContent = reading ? 'Текст для пересказа' : 'Что сделать'
  $('#questionOne').required = $('#questionTwo').required = reading
}
$('#kind').onchange = readingMode
$('#demoTask').onclick = () => {
  const example = $('#kind').value === 'reading' ? story : exercise
  $('#title').value = example.title
  $('#text').value = example.text
  if (example.questions) {
    $('#questionOne').value = example.questions[0]
    $('#questionTwo').value = example.questions[1]
    $('#questionTwo').setCustomValidity('')
  }
}
for (const button of document.querySelectorAll('[data-close]')) button.onclick = () => $('#' + button.dataset.close).close()
$('#assignmentForm').onsubmit = async event => {
  event.preventDefault()
  const due = $('#dueAt').value
  const reading = $('#kind').value === 'reading'
  const questions = [$('#questionOne').value.trim(), $('#questionTwo').value.trim()]
  $('#questionTwo').setCustomValidity(reading && questions[0].toLocaleLowerCase('ru') === questions[1].toLocaleLowerCase('ru') ? 'Напиши другой вопрос.' : '')
  if (!event.currentTarget.reportValidity()) return
  const ok = await action('save', {
    id: $('#assignmentId').value || undefined,
    title: $('#title').value, text: $('#text').value,
    dueAt: due ? new Date(due).toISOString() : null,
    ...(reading ? { kind: 'reading', questions } : {})
  })
  // The dialog stays open on failure so the parent's draft remains available.
  if (ok) $('#editor').close()
}
$('#questionOne').oninput = $('#questionTwo').oninput = () => $('#questionTwo').setCustomValidity('')
$('#deviceForm').onsubmit = async event => {
  event.preventDefault()
  const ok = await action('bind', { id: $('#deviceId').value.trim(), serviceUid: $('#serviceUid').value.trim() })
  if (ok) $('#devices').close()
}
$('#revoke').onclick = async () => {
  const id = $('#deviceId').value.trim()
  if (!id) { $('#deviceId').reportValidity(); return }
  if (await action('revoke', id)) $('#devices').close()
}
$('#confirmCancel').onclick = async () => {
  if (await action('cancel', cancelling)) $('#cancelDialog').close()
}
window.klodikAdmin.onState(render)
window.klodikAdmin.snapshot().then(initial => {
  if (initial.cloudProject) {
    $('header .environment').textContent = 'Firebase · ' + initial.cloudProject
    $('#loginForm .fields').hidden = true
    for (const input of document.querySelectorAll('#loginForm input')) {
      input.disabled = true
      input.closest('label').hidden = true
    }
    $('#loginForm button').textContent = 'Войти в тестовую семью'
    $('#login .footnote').textContent = 'Задания и результаты сохраняются в облаке. Используй только вымышленные данные.'
  }
  render(initial)
}).catch(() => {
  $('#notice').hidden = false
  $('#notice').textContent = 'Не удалось открыть локальную админку.'
})
setInterval(() => {
  if (state.signedIn) window.klodikAdmin.snapshot().then(next => renderScreen(next.screen)).catch(() => {})
}, 60000)
