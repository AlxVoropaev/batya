import katex from '../node_modules/katex/dist/katex.mjs'

// Keep ordinary dollar amounts like "$5 и $10" as text.
const math = /(?<!\\)(?:\\\(([\s\S]+?)\\\)|\\\[([\s\S]+?)\\\]|\$\$([\s\S]+?)\$\$|\$(?![\s$])([^\n$]*?)(?<!\s)\$(?![\d$]))/gu

function appendMath(parent, text) {
  let offset = 0
  for (const match of text.matchAll(math)) {
    const [raw, inline, block, dollars, single] = match
    const displayMode = block !== undefined || dollars !== undefined
    const before = text.slice(offset, match.index)
    parent.append(displayMode ? before.replace(/\r?\n[ \t]*$/, '') : before)
    offset = match.index + raw.length
    const formula = document.createElement('span')
    try {
      katex.render(inline ?? block ?? dollars ?? single, formula, {
        displayMode, trust: false, strict: 'ignore', throwOnError: true,
        maxExpand: 500, maxSize: 10
      })
    } catch {
      // Keep an invalid formula readable without logging the pupil's text.
      parent.append(raw)
      continue
    }
    if (displayMode) {
      // The block already supplies vertical spacing.
      offset += text.slice(offset).match(/^[ \t]*\r?\n/)?.[0].length || 0
    } else {
      formula.className = 'inline-math'
    }
    parent.append(formula)
  }
  parent.append(text.slice(offset))
}

export function renderAnswer(body, text) {
  // Only KaTeX creates math markup. All other model output stays plain text.
  for (const part of text.split(/(\*\*[^*\n]+\*\*)/g)) {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      const strong = document.createElement('strong')
      appendMath(strong, part.slice(2, -2))
      body.append(strong)
    } else {
      appendMath(body, part)
    }
  }
}
