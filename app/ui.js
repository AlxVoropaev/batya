import { setupScanner } from './scanner.mjs'
import { renderAnswer } from './answer.mjs'
import { setupVoice } from './voice.mjs'
import { subjects } from './subjects.mjs'
import { setupPlan } from './plan.mjs'

const $ = selector => document.querySelector(selector)
function element(tag, text, className) {
  const node = document.createElement(tag)
  if (text) node.textContent = text
  if (className) node.className = className
  return node
}
function icon(name) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  const use = document.createElementNS(ns, 'use')
  use.setAttribute('href', '#' + name)
  svg.append(use)
  svg.setAttribute('class', name)
  return svg
}
function button(name, label, action) {
  const node = element('button', label, 'row')
  node.prepend(icon(name))
  node.onclick = action
  return node
}
let timer
function notice(text) {
  clearTimeout(timer)
  $('#notice').textContent = text
  $('#notice').hidden = false
  timer = setTimeout(() => { $('#notice').hidden = true }, 3400)
}

const question = $('#question')
const temp = $('#temp')
const prefs = $('#prefs')
const chats = new Map()
let chat, pending, photo, photoVersion = 0, loadingPhoto = false
const isBusy = () => !!pending && pending === chat
const voice = setupVoice({ question, notice, settings, busy: () => !!pending })
const plan = setupPlan({
  open: openAssignment,
  notice,
  getReadingDraft: () => chat?.readingDraft,
  saveReadingDraft: values => {
    if (!chat?.assignment) return
    chat.readingDraft = values
    if (!chat.temporary) chats.set(chat.id, chat)
    remember(chat)
  },
  submitReading: text => {
    voice.cancel()
    if (pending) return notice('Дождись ответа Клодика. Пересказ и ответы сохранены.')
    question.value = text
    saveDraft()
    submit()
  }
})

// Reuse the chat database of an existing profile without copying private messages.
const db = indexedDB.databases().then(databases => new Promise((resolve, reject) => {
  const name = databases.some(db => db.name === 'batya') ? 'batya' : 'klodik'
  const open = indexedDB.open(name, 1)
  open.onupgradeneeded = () => open.result.createObjectStore('chats', { keyPath: 'id' })
  open.onsuccess = () => resolve(open.result)
  open.onerror = reject
}))
async function store(method, arg) {
  const connection = await db
  return new Promise((resolve, reject) => {
    const tx = connection.transaction('chats', method === 'getAll' ? 'readonly' : 'readwrite')
    const request = tx.objectStore('chats')[method](arg)
    tx.oncomplete = () => resolve(request.result)
    tx.onabort = reject
  })
}
function remember(item) {
  if (item.temporary || !chats.has(item.id)) return
  store('put', item).catch(() => notice('Не удалось сохранить чат на устройстве'))
  listChats()
}

function listChats() {
  const searching = $('#searchBox').open
  const filter = searching ? $('#query').value.trim().toLowerCase() : ''
  const container = searching ? $('#results') : $('#recent')
  container.replaceChildren()
  const items = [...chats.values()].sort((a,b) => b.time - a.time)
  for (const item of items) {
    if (filter && !item.subject.toLowerCase().includes(filter) &&
        !item.messages.some(m => m.text.toLowerCase().includes(filter))) continue
    const row = element('div', '', 'item' + (item === chat ? ' current' : ''))
    const open = button('chat', '', () => {
      $('#searchBox').close()
      showChat(item)
    })
    open.append(element('span', item.title))
    open.title = item.title
    row.append(open)
    if (!searching) {
      const del = button('trash', '', () => {
        $('#confirm').onclick = async () => {
          // Ignore late replies while the delete transaction is pending.
          if (!chats.delete(item.id)) return
          if (item === pending) window.klodik.stop()
          try {
            await store('delete', item.id)
          } catch {
            chats.set(item.id, item)
            $('#deletion').close()
            return notice('Не удалось удалить чат с диска')
          }
          $('#deletion').close()
          if (item === chat) {
            // Switching chats normally saves the previous draft, including assignments.
            chat = undefined
            newChat()
          } else listChats()
        }
        $('#deletion').showModal()
      })
      del.className = 'icon'
      del.title = 'Удалить чат'
      row.append(del)
    }
    container.append(row)
  }
  if (!container.childElementCount) container.append(element('p', filter ? 'Чаты не найдены' : 'Здесь появятся твои чаты'))
}

function choose(subject) {
  chat.subject = subject
  $('#subject').replaceChildren(icon(subjects[subject] || 'book'), subject || 'Предмет', icon('down'))
  document.querySelectorAll('nav button, #choices button').forEach(node => {
    node.classList.toggle('selected', node.dataset.subject === subject)
  })
  $('#choices').hidePopover()
  remember(chat)
  question.focus()
}

function newChat(subject = '', temporary = false) {
  showChat({ id: crypto.randomUUID(), subject, temporary, messages: [] })
}
function saveDraft() {
  if (!chat) return
  chat.draft = { text: question.value, photo }
  if (chat.assignment && !chat.temporary) chats.set(chat.id, chat)
  remember(chat)
}
function openAssignment(assignment) {
  const existing = [...chats.values()].find(item => !item.temporary && item.assignment?.id === assignment.id && item.assignment?.version === assignment.version)
  if (existing) {
    existing.assignment = assignment
    showChat(existing)
    plan.showContext(existing.assignment)
  } else {
    showChat({ id: crypto.randomUUID(), title: assignment.title, subject: '', temporary: false, messages: [], assignment, time: Date.now() })
  }
}
function showChat(item) {
  if (item === chat) return
  voice.cancel()
  saveDraft()
  if (isBusy() && chat.temporary) window.klodik.stop()
  chat = item
  temp.setAttribute('aria-pressed', String(chat.temporary))
  question.value = chat.draft?.text || ''
  setPhoto(chat.draft?.photo || '')
  choose(chat.subject)
  listChats()
  render(chat.messages.at(-1)?.role === 'user' && !isBusy() ? 'Ответ не получен.' : '')
}

function render(error) {
  plan.showContext(chat.assignment)
  $('#thread').hidden = !chat.messages.length
  $('#title').textContent = chat.title || ''
  const messages = $('#messages')
  messages.replaceChildren()
  const entries = [...chat.messages]
  if (isBusy()) entries.push({ role: 'assistant', text: 'Думаю…' })
  if (error) entries.push({ role: 'assistant', text: error })
  for (const message of entries) {
    const article = element('article', '', message.role)
    if (message.role === 'user') {
      if (message.photo) {
        const image = new Image()
        image.alt = 'Задание'
        image.src = message.photo
        image.onclick = () => image.classList.toggle('large')
        article.append(image)
      }
      article.append(message.text)
    } else {
      const avatar = new Image()
      avatar.src = 'cat.svg'
      avatar.alt = 'Клодик'
      const body = element('div')
      renderAnswer(body, message.text)
      if (error && message === entries.at(-1)) {
        const retry = element('button', 'Повторить')
        retry.onclick = () => submit(true)
        body.append(retry)
      } else if (chat.messages.includes(message)) {
        const copy = button('copy', '', async () => {
          await navigator.clipboard.writeText(message.text)
          notice('Ответ скопирован')
        })
        copy.title = 'Скопировать ответ'
        copy.className = 'icon'
        body.append(copy)
      }
      article.append(avatar, body)
    }
    messages.append(article)
  }
  $('#send').replaceChildren(icon(isBusy() ? 'square' : 'arrow'))
  $('#send').title = isBusy() ? 'Остановить' : 'Отправить'
  $('#thread').scrollTop = $('#thread').scrollHeight
}

async function submit(retry = false) {
  if (voice.active()) return
  if (isBusy()) return window.klodik.stop()
  if (pending) return notice('В другом чате ещё готовится ответ')
  if (loadingPhoto) return notice('Дождись загрузки фото')
  const text = question.value.trim()
  if (!retry && !text && !photo) return question.focus()
  const item = chat
  const status = await window.klodik.status()
  if (status === 'missing') return settings('Чтобы начать, попроси взрослого добавить ключ OpenAI. Черновик останется в чате.')
  if (status === 'unavailable-service') return notice('Служба Клодика пока недоступна. Черновик сохранён, попробуй чуть позже.')
  if (item.assignment && !await plan.validate(item.assignment)) return
  if (pending || item !== chat || voice.active()) return
  if (!retry) {
    item.messages.push({ role: 'user', text, photo, ...(item.assignment ? { attemptId: crypto.randomUUID() } : {}) })
    item.title ||= text.slice(0, 65) || item.subject || 'Фото задания'
    question.value = ''
    setPhoto()
    delete item.draft
  }
  item.time = Date.now()
  if (!item.temporary) chats.set(item.id, item)
  pending = item
  remember(item)
  render()
  question.focus()
  let result
  try {
    const attempt = item.messages.at(-1)
    if (item.assignment && !attempt.attemptId) attempt.attemptId = crypto.randomUUID()
    result = await window.klodik.ask({ subject: item.subject, messages: item.messages.slice(-20), ...(item.assignment ? { assignment: { id: item.assignment.id, version: item.assignment.version, attemptId: attempt.attemptId } } : {}) })
  } catch {
    result = { error: 'Не удалось получить ответ.' }
  }
  pending = null
  if (result.text) {
    item.messages.push({ role: 'assistant', text: result.text })
    if (item.assignment && result.progress) plan.update(item.assignment, result.progress)
    remember(item)
  }
  if (item === chat) render(result.error)
}

function setPhoto(src = '') {
  photoVersion++
  photo = src
  loadingPhoto = false
  $('#preview').hidden = !src
  if (src) $('#preview img').src = src
  else $('#preview img').removeAttribute('src')
}

async function attach(file) {
  if (!file) return
  if (!['image/jpeg','image/webp','image/png'].includes(file.type) || file.size > 15 * 1024 ** 2) {
    return notice('Выбери фото JPG, PNG или WebP до 15 МБ')
  }
  const version = ++photoVersion
  loadingPhoto = true
  try {
    const bitmap = await createImageBitmap(file)
    const canvas = element('canvas')
    const scale = Math.min(1, 1800 / Math.max(bitmap.width, bitmap.height))
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    bitmap.close()
    if (version !== photoVersion) return
    const jpeg = canvas.toDataURL('image/jpeg', 0.87)
    if (jpeg.length > 4_000_000) throw Error()
    setPhoto(jpeg)
    saveDraft()
    question.focus()
  } catch {
    notice('Не удалось прочитать фото. Попробуй другое изображение.')
  } finally {
    if (version === photoVersion) loadingPhoto = false
  }
}

async function settings(message) {
  const status = await window.klodik.status()
  $('#state').textContent = message || {
    env: 'Ключ задан через OPENAI_API_KEY.',
    saved: 'Ключ сохранён на устройстве. Введи новый для замены.',
    missing: 'Добавь ключ для ответов Клодика. Он сохранится на этом устройстве.',
    service: 'Ответы готовит служба Клодика. Настройки подключения доступны взрослому.',
    'unavailable-service': 'Служба Клодика пока недоступна. Настройки подключения доступны взрослому.'
  }[status]
  $('#key').value = ''
  $('#forget').hidden = status !== 'saved'
  $('#key').hidden = $('#save').hidden = ['env', 'service', 'unavailable-service'].includes(status)
  prefs.showModal()
  if (!$('#key').hidden) $('#key').focus()
}
async function setKey(value) {
  try {
    const status = await window.klodik.setKey(value)
    if (status === 'invalid') {
      $('#state').textContent = 'Проверь ключ. Он должен начинаться с sk-'
      return
    }
    if (status === 'unavailable') throw Error()
    prefs.close()
    notice(value ? 'Ключ сохранён. Теперь можно отправить вопрос.' : 'Ключ удалён')
    question.focus()
  } catch {
    $('#state').textContent = 'Хранилище ключей недоступно. Проверь доступ к нему в системе.'
  }
}
function theme(dark) {
  document.documentElement.classList.toggle('dark', dark)
  $('#theme').replaceChildren(icon(dark ? 'sun' : 'moon'))
  localStorage.theme = dark ? 'dark' : 'light'
}

document.body.classList.toggle('mac', window.klodik.mac)
document.querySelectorAll('[data-icon]').forEach(node => node.prepend(icon(node.dataset.icon)))
document.querySelectorAll('.dismiss').forEach(node => node.onclick = () => node.closest('dialog').close())
$('#settings').title = 'Настройки'
$('#settings').onclick = () => settings()
function showUpdate({ state, version }) {
  const descriptions = {
    idle: 'Автообновление',
    checking: 'Проверяю обновления…',
    current: 'Установлена последняя версия',
    downloading: 'Скачиваю версию ' + version + '…',
    ready: 'Версия ' + version + ' установится при выходе из приложения.',
    manual: 'Доступна версия ' + version + '. Для этой сборки нужна ручная установка.',
    error: 'Не удалось проверить или скачать обновление.'
  }
  $('#updates').hidden = state === 'development'
  $('#newRelease').hidden = state !== 'manual'
  $('#newRelease').onclick = () => window.klodik.openRelease()
  $('#settings').classList.toggle('available', ['ready', 'manual'].includes(state))
  $('#updateStatus').textContent = descriptions[state] || ''
  $('#checkUpdates').hidden = ['checking', 'downloading', 'ready'].includes(state)
  $('#checkUpdates').textContent = state === 'manual' ? 'Открыть релиз' : 'Проверить обновления'
  $('#checkUpdates').onclick = state === 'manual' ? () => window.klodik.openRelease() : () => window.klodik.checkUpdates()
}
window.klodik.onUpdate(showUpdate)
window.klodik.updates().then(showUpdate)
prefs.onclose = () => { $('#key').value = '' }
$('#config').onsubmit = event => {
  event.preventDefault()
  const value = $('#key').value.trim()
  if (value) setKey(value)
  else $('#state').textContent = 'Сначала введи ключ OpenAI API'
}
$('#forget').onclick = () => setKey('')
$('#expand').onclick = $('#collapse').onclick = () => document.body.classList.toggle('collapsed')
$('#theme').onclick = () => theme(localStorage.theme !== 'dark')
theme(localStorage.theme === 'dark')
$('#new').onclick = () => newChat()
temp.onclick = () => {
  voice.cancel()
  if (chat.messages.length) return newChat(chat.subject, !chat.temporary)
  chat.temporary = !chat.temporary
  temp.setAttribute('aria-pressed', String(chat.temporary))
  question.focus()
}
for (const [label, name] of Object.entries({ '': 'book', ...subjects })) {
  const option = button(name, label || 'Без предмета', () => choose(label))
  option.dataset.subject = label
  $('#choices').append(option)
  if (!label) continue
  const start = button(name, label, () => chat.messages.length ? newChat(label, chat.temporary) : choose(label))
  start.dataset.subject = label
  $('#subjects').append(start)
}
document.querySelectorAll('[data-start]').forEach(node => {
  node.onclick = () => {
    if (voice.active()) return notice('Сначала заверши диктовку или нажми Esc.')
    const [before, after] = node.dataset.start.split('|')
    const existing = question.value
    if (existing.length + before.length + after.length > question.maxLength) return notice('Сократи вопрос')
    question.value = before + existing + after
    question.focus()
    question.setSelectionRange(before.length + existing.length, before.length + existing.length)
  }
})
$('#attach').onclick = () => $('#file').click()
setupScanner(src => {
  setPhoto(src)
  saveDraft()
  question.focus()
}, () => $('#file').click())
$('#file').onchange = event => {
  attach(event.target.files[0])
  event.target.value = ''
}
$('#preview button').onclick = () => { setPhoto(); saveDraft() }
question.addEventListener('input', saveDraft)
question.onpaste = event => {
  if (event.clipboardData.files.length) {
    event.preventDefault()
    attach(event.clipboardData.files[0])
  }
}
$('#composer').onsubmit = event => {
  event.preventDefault()
  submit()
}
question.onkeydown = event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault()
    if (!isBusy()) submit()
  }
}
$('kbd').textContent = window.klodik.mac ? '⌘ K' : 'Ctrl K'
$('#find').onclick = () => {
  $('#query').value = ''
  $('#searchBox').showModal()
  $('#query').focus()
  listChats()
}
$('#query').oninput = listChats
document.onkeydown = event => {
  if (!(event.metaKey || event.ctrlKey) || $('dialog[open]')) return
  if (event.code === 'KeyK') $('#find').click()
  if (event.code === 'KeyN') newChat()
}
newChat()
store('getAll').then(items => {
  for (const item of items) chats.set(item.id, item)
  listChats()
}).catch(() => notice('История чатов недоступна'))
