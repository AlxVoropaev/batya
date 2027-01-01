const assert = require('node:assert/strict')

module.exports = async function testAnswer(page) {
  const answer = page.locator('.assistant > div').first()
  assert.equal(await answer.locator('.inline-math .katex').count(), 2)
  assert.equal(await answer.locator('math mfrac').count(), 2)
  assert.equal(await answer.locator('.katex-display math msqrt').count(), 1)
  assert.equal(await answer.locator('.katex-display math msup').count(), 1)
  assert.equal(await answer.locator('strong').textContent(), 'Дроби')
  const copied = await answer.evaluate(async node => {
    // Test the copy button without touching the system clipboard.
    const clipboard = navigator.clipboard
    let value
    clipboard.writeText = async text => { value = text }
    try {
      node.querySelector('[title="Скопировать ответ"]').click()
      return value
    } finally {
      delete clipboard.writeText
    }
  })
  assert.ok(copied.includes('\\(\\frac{1}{3}\\)') && copied.includes('\\[\\sqrt{x^2+1}\\]'))
  assert.ok(await page.evaluate(async () => {
    await document.fonts.ready
    return [...document.fonts].some(font => font.family === 'KaTeX_Main' && font.status === 'loaded')
  }))

  const result = await page.evaluate(async () => {
    const { renderAnswer } = await import('./answer.mjs')
    const body = document.createElement('div')
    body.className = 'assistant'
    body.style.width = '240px'
    document.body.append(body)
    const invalid = '\\(\\frac{1}\\)'
    renderAnswer(body, [
      'Сравни $5 и $10. Затем $x^2$ и ' + invalid,
      '<img src=x> \\(\\href{https://example.org}{x}\\) \\(\\includegraphics{https://example.org/a.png}\\)',
      '$$' + 'x+'.repeat(60) + '1$$'
    ].join('\n'))
    const block = body.querySelector('.katex-display')
    const checks = {
      prices: body.textContent.includes('$5 и $10'),
      fallback: body.textContent.includes(invalid),
      safe: !body.querySelector('img, a, script'),
      dollars: !!body.querySelector('.inline-math msup'),
      scroll: block.scrollWidth > block.clientWidth && block.clientWidth <= 240
    }
    body.remove()
    return checks
  })
  assert.deepEqual(result, { prices: true, fallback: true, safe: true, dollars: true, scroll: true })
}
