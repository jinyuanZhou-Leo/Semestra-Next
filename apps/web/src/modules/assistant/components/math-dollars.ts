/**
 * Single dollar signs write formulas in an answer (`$x^2$`), and also prices ("$5 and $10").
 * The renderer's own option (`singleDollarTextMath`) takes every `$` pair as a formula, so
 * amounts would turn into one. Pandoc's rule fixes that and is kept here: a `$` opens a formula
 * only when a non-space follows it, and closes one only when a non-space precedes it and no digit
 * follows. Every other `$` is escaped, so amounts stay text.
 *
 * Known limits: "$5 each, or $x$" still reads as one formula (as in pandoc); a formula still being
 * streamed ("$x^") shows as text until its closing `$` arrives, as it would without this. A
 * paragraph is one unit, so a formula may continue on the next line. Code (fenced or inline) and
 * display formulas (`$$`) are left alone.
 */
export function escapeCurrency(text: string): string {
  if (!text.includes('$')) return text
  const out: string[] = []
  let paragraph: string[] = []
  let fence = false
  let display = false
  const flush = () => {
    if (!paragraph.length) return
    // Inline code stays as written; the text between is escaped.
    const joined = paragraph.join('\n')
    out.push(
      joined
        .split(/(`+[^`]*`+)/)
        .map((part, i) => (i % 2 === 1 ? part : escapeRun(part)))
        .join(''),
    )
    paragraph = []
  }
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) {
      flush()
      fence = !fence
      out.push(line)
    } else if (fence) {
      out.push(line)
    } else if (display || line.includes('$$')) {
      flush()
      if ((line.match(/\$\$/g) ?? []).length % 2 === 1) display = !display
      out.push(line)
    } else if (line.trim() === '') {
      flush()
      out.push(line)
    } else {
      paragraph.push(line)
    }
  }
  flush()
  return out.join('\n')
}

function escapeRun(run: string): string {
  let out = ''
  let i = 0
  while (i < run.length) {
    const ch = run[i]
    if (ch === '\\') {
      out += run.slice(i, i + 2)
      i += 2
    } else if (ch !== '$') {
      out += ch
      i += 1
    } else {
      const close = /\S/.test(run[i + 1] ?? ' ') ? closing(run, i + 1) : -1
      if (close < 0) {
        out += '\\$'
        i += 1
      } else {
        out += run.slice(i, close + 1)
        i = close + 1
      }
    }
  }
  return out
}

/** Where the formula opened before `from` ends: a `$` after a non-space and not before a digit. */
function closing(run: string, from: number): number {
  for (let j = from; j < run.length; j++) {
    if (run[j] === '\\') {
      j += 1
    } else if (run[j] === '$' && /\S/.test(run[j - 1] ?? ' ') && !/\d/.test(run[j + 1] ?? '')) {
      return j
    }
  }
  return -1
}
