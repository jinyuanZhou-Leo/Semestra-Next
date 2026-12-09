/**
 * Single dollar signs write formulas in an answer (`$x^2$`), and also prices ("$5 and $10").
 * As pandoc does, a `$` opens a formula only when a word character follows it and closes one only
 * when one precedes it and no digit follows; every other `$` is escaped, so amounts stay text.
 * Code (fenced or inline) and display formulas (`$$`) are left alone.
 */
export function escapeCurrency(text: string): string {
  if (!text.includes('$')) return text
  let fence = false
  let display = false
  return text
    .split('\n')
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) {
        fence = !fence
        return line
      }
      if (fence) return line
      const toggles = (line.match(/\$\$/g) ?? []).length % 2 === 1
      if (display || line.includes('$$')) {
        if (toggles) display = !display
        return line
      }
      // Inline code stays as written; the text between is escaped.
      return line
        .split(/(`+[^`]*`+)/)
        .map((part, i) => (i % 2 === 1 ? part : escapeLine(part)))
        .join('')
    })
    .join('\n')
}

function escapeLine(line: string): string {
  let out = ''
  let i = 0
  while (i < line.length) {
    const ch = line[i]
    if (ch === '\\') {
      out += line.slice(i, i + 2)
      i += 2
      continue
    }
    if (ch !== '$') {
      out += ch
      i += 1
      continue
    }
    const close = /\S/.test(line[i + 1] ?? ' ') ? closing(line, i + 1) : -1
    if (close < 0) {
      out += '\\$'
      i += 1
    } else {
      out += line.slice(i, close + 1)
      i = close + 1
    }
  }
  return out
}

/** Where the formula opened before `from` ends: a `$` after a non-space and not before a digit. */
function closing(line: string, from: number): number {
  for (let j = from; j < line.length; j++) {
    if (line[j] === '\\') {
      j += 1
    } else if (line[j] === '$' && /\S/.test(line[j - 1] ?? ' ') && !/\d/.test(line[j + 1] ?? '')) {
      return j
    }
  }
  return -1
}
