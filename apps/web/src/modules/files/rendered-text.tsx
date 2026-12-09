import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { MarkdownContent } from './components/Markdown'
import { textOf } from './highlight'

// Pages already rendered for counting, by their Markdown: finding again (another word) is cheap.
const LIMIT = 2000
const texts = new Map<string, string>()

/**
 * The text a page of the text view shows (as Markdown, or as written for plain text), as its marks are found in it (`textOf`): the page is
 * rendered the way the view renders it, off screen, so link targets, Markdown signs and LaTeX
 * source are not counted, and a word cut up by formatting is counted as the view marks it.
 */
export function renderedText(markdown: string, math: boolean, plain = false): string {
  const key = `${plain ? 2 : math ? 1 : 0}${markdown}`
  const known = texts.get(key)
  if (known !== undefined) return known
  const host = document.createElement('div')
  const root = createRoot(host)
  flushSync(() =>
    root.render(
      plain ? <pre>{markdown}</pre> : <MarkdownContent math={math}>{markdown}</MarkdownContent>,
    ),
  )
  const { text } = textOf(host)
  root.unmount()
  if (texts.size >= LIMIT) texts.clear()
  texts.set(key, text)
  return text
}
