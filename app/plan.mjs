const $ = selector => document.querySelector(selector)

function node(tag, text, className = '') {
  const result = document.createElement(tag)
  result.textContent = text
  if (className) result.className = className
  return result
}

function description(item) {
  const parts = [item.source === 'mojo' ? 'Из дневника' : 'От Бати', 'Версия ' + item.version]
  if (item.dueAt) {
    const date = new Date(item.dueAt)
    if (!Number.isNaN(date.valueOf())) parts.push('до ' + date.toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }))
  }
  return parts.join(' · ')
}

function progressText(item) {
  const progress = item.progress
  if (!progress || (progress.version !== undefined && progress.version !== item.version)) return 'Покажи свою попытку, и разберёмся вместе.'
  if (progress.outcome === 'passed') return 'Проверено. Можно переходить к следующему заданию.'
  if (progress.outcome === 'retry') return 'Есть что поправить. Попробуем ещё раз?'
  return 'Задание получено. С чего начнём?'
}

export function setupPlan({ open, notice, getReadingDraft, saveReadingDraft, submitReading }) {
  let enabled = false
  let list = []
  let current = null
  let busy = false
  let sequence = 0

  function showContext(item) {
    current = item || null
    $('#assignmentContext').hidden = !enabled || !item
    if (!item) return
    $('#assignmentTitle').textContent = item.title
    $('#assignmentText').textContent = item.text
    $('#assignmentMeta').textContent = description(item)
    $('#assignmentStatus').textContent = progressText(item)
    $('#openReading').hidden = item.kind !== 'reading'
  }

  function render() {
    $('#planList').replaceChildren()
    for (const item of list) {
      const button = node('button', '', 'plan-item')
      button.type = 'button'
      button.dataset.assignment = item.id
      button.append(node('strong', item.title), node('span', description(item)), node('span', item.text, 'plan-description'), node('span', progressText(item)))
      button.onclick = () => {
        $('#planDialog').close()
        open(structuredClone(item))
        if (item.kind === 'reading') showReading()
      }
      $('#planList').append(button)
    }
  }

  async function refresh() {
    const request = ++sequence
    busy = true
    $('#refreshPlan').disabled = true
    $('#planState').textContent = 'Обновляю задания…'
    try {
      const items = await window.klodik.listPlan()
      if (request !== sequence) return false
      if (!Array.isArray(items)) throw Error()
      list = items.filter(item => !item.cancelled)
      render()
      $('#planState').textContent = list.length ? 'Выбери задание и покажи, что уже получилось.' : 'Пока заданий нет. Можно задать свой вопрос в чате.'
      if (list.some(item => item.waitingForSync)) {
        $('#planState').textContent = 'Изменения сохранены на ноутбуке. Батя получит их, когда появится связь. Можно продолжать.'
      }
      if (current) markFreshness(current)
      return true
    } catch {
      if (request === sequence) $('#planState').textContent = 'Не удалось обновить задания. Попробуй ещё раз.'
      return false
    } finally {
      if (request === sequence) {
        busy = false
        $('#refreshPlan').disabled = false
      }
    }
  }

  function markFreshness(item) {
    const latest = list.find(entry => entry.id === item.id)
    if (!latest) {
      $('#assignmentStatus').textContent = 'Это задание больше не доступно. Проверь список заданий.'
      return false
    }
    if (latest.version !== item.version) {
      $('#assignmentStatus').textContent = 'Задание изменилось. Открой новую версию в списке заданий.'
      return false
    }
    return true
  }

  async function show() {
    if (!enabled) return
    $('#planDialog').showModal()
    await refresh()
  }
  $('#planButton').onclick = show
  $('#assignmentPlan').onclick = show
  $('#refreshPlan').onclick = refresh
  const readingFields = ['#readingRetelling', '#readingAnswer1', '#readingAnswer2']
  function showReading() {
    if (current?.kind !== 'reading' || !Array.isArray(current.questions) || current.questions.length !== 2) return
    $('#readingTitle').textContent = current.title
    $('#readingText').textContent = current.text
    $('#readingQuestion1').textContent = '1. ' + current.questions[0]
    $('#readingQuestion2').textContent = '2. ' + current.questions[1]
    $('#readingState').textContent = ''
    const draft = getReadingDraft() || ['', '', '']
    readingFields.forEach((selector, index) => { $(selector).value = draft[index] || '' })
    $('#readingDialog').showModal()
  }
  $('#openReading').onclick = showReading
  readingFields.forEach(selector => $(selector).addEventListener('input', () => {
    saveReadingDraft(readingFields.map(field => $(field).value))
  }))
  $('#readingForm').onsubmit = event => {
    event.preventDefault()
    const values = readingFields.map(field => $(field).value.trim())
    const empty = values.findIndex(value => !value)
    if (empty !== -1) {
      $('#readingState').textContent = 'Добавь пересказ и ответы на оба вопроса. Черновик сохранён.'
      $(readingFields[empty]).focus()
      return
    }
    saveReadingDraft(values)
    $('#readingDialog').close()
    submitReading('Пересказ: ' + values[0] + '\nОтвет 1: ' + values[1] + '\nОтвет 2: ' + values[2])
  }

  const ready = Promise.resolve().then(async () => {
    enabled = typeof window.klodik.planEnabled === 'function' && await window.klodik.planEnabled() === true
    $('#planButton').hidden = !enabled
    return enabled
  }).catch(() => false)

  return {
    ready,
    showContext,
    async validate(item) {
      if (!item) return true
      if (!await ready || busy) {
        notice('Дождись обновления заданий')
        return false
      }
      if (!await refresh()) {
        notice('Не удалось проверить версию задания. Черновик сохранён.')
        return false
      }
      const valid = markFreshness(item)
      if (!valid) notice('Проверь актуальную версию в списке заданий. Черновик сохранён.')
      return valid
    },
    update(item, progress) {
      item.progress = progress
      const latest = list.find(entry => entry.id === item.id && entry.version === item.version)
      if (latest) latest.progress = progress
      if (current?.id === item.id && current?.version === item.version) showContext(item)
    }
  }
}
