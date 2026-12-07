import { useQueries } from '@tanstack/react-query'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { useEffect, useState } from 'react'
import { CHUNK, chunkOptions } from './document-pages'
import { matchSpans } from './highlight'

/** One place a search term occurs: the how-manyth match (from 0) on its page. */
export type Occurrence = { page: number; match: number }

function occurrences(pages: readonly { page: number; count: number }[]): Occurrence[] {
  return pages.flatMap(({ page, count }) =>
    Array.from({ length: count }, (_, match) => ({ page, match })),
  )
}

// A PDF's text as its text layer lays it out: the runs back to back, a line break after a line.
const pdfTexts = new WeakMap<PDFDocumentProxy, Map<number, Promise<string>>>()
function pdfPageText(doc: PDFDocumentProxy, page: number): Promise<string> {
  const pages = pdfTexts.get(doc) ?? new Map<number, Promise<string>>()
  pdfTexts.set(doc, pages)
  let text = pages.get(page)
  if (!text) {
    text = doc
      .getPage(page)
      .then((proxy) => proxy.getTextContent())
      .then((content) =>
        content.items
          .map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : ''))
          .join(''),
      )
    pages.set(page, text)
  }
  return text
}

/**
 * Every place the terms occur in a PDF, in reading order (the find field of the original view),
 * from the text pdf.js reads, which is what its text layer marks. Null while it is being read.
 */
export function usePdfOccurrences(
  doc: PDFDocumentProxy | null,
  terms: readonly string[],
): Occurrence[] | null {
  const key = terms.join('\n')
  const [found, setFound] = useState<{ doc: PDFDocumentProxy; key: string; list: Occurrence[] }>()
  useEffect(() => {
    if (!doc || !key) return
    let live = true
    const words = key.split('\n')
    void (async () => {
      const counts: { page: number; count: number }[] = []
      for (let page = 1; page <= doc.numPages; page += 1) {
        const text = await pdfPageText(doc, page).catch(() => '')
        if (!live) return
        counts.push({ page, count: matchSpans(text, words).length })
      }
      setFound({ doc, key, list: occurrences(counts) })
    })()
    return () => {
      live = false
    }
  }, [doc, key])
  return found && found.doc === doc && found.key === key ? found.list : null
}

/**
 * Every place the terms occur in the text the pipeline read (the find field of the text view),
 * counted line by line as the text view marks them. Null while the pages are being read.
 */
export function useTextOccurrences(
  itemId: string | undefined,
  pageCount: number,
  terms: readonly string[],
): Occurrence[] | null {
  const finding = Boolean(itemId) && terms.length > 0
  const chunks = finding ? Array.from({ length: Math.ceil(pageCount / CHUNK) }, (_, i) => i) : []
  const reads = useQueries({ queries: chunks.map((chunk) => chunkOptions(itemId ?? '', chunk)) })
  if (!finding || reads.some((read) => read.isPending)) return null
  return occurrences(
    reads.flatMap((read) =>
      (read.data?.pages ?? []).map((page) => ({
        page: page.page_no,
        count: page.markdown
          .split('\n')
          .reduce((sum, line) => sum + matchSpans(line, terms).length, 0),
      })),
    ),
  )
}
