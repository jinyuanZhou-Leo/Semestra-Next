import type { OutlineEntry } from '@semestra/api-client'
import type { PDFDocumentProxy } from 'pdfjs-dist'

type Node = Awaited<ReturnType<PDFDocumentProxy['getOutline']>>[number]

/**
 * A PDF's own bookmarks as contents entries (level from 1, page from 1), in reading order. Entries
 * that lead nowhere (a link out, a broken destination) are left out; an empty list means the PDF
 * has none, or none that can be read.
 */
export async function pdfOutline(doc: PDFDocumentProxy): Promise<OutlineEntry[]> {
  const entries: OutlineEntry[] = []
  async function walk(nodes: readonly Node[], level: number) {
    for (const node of nodes) {
      const page = await pageOf(doc, node.dest)
      const title = node.title.trim()
      if (page !== null && title) entries.push({ title, level, page })
      if (node.items.length > 0) await walk(node.items, level + 1)
    }
  }
  // A PDF whose bookmarks can't be read is treated as having none.
  const nodes = await doc.getOutline().catch(() => null)
  await walk(nodes ?? [], 1)
  return entries
}

async function pageOf(doc: PDFDocumentProxy, dest: Node['dest']): Promise<number | null> {
  try {
    const explicit = typeof dest === 'string' ? await doc.getDestination(dest) : dest
    const target: unknown = explicit?.[0]
    if (typeof target === 'number') return target + 1
    if (target && typeof target === 'object' && 'num' in target && 'gen' in target)
      return (await doc.getPageIndex(target as { num: number; gen: number })) + 1
  } catch {
    // A destination the file names but does not have.
  }
  return null
}
