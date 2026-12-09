import type { ItemOut } from '@semestra/api-client'
import { m } from '@/paraglide/messages'
import { previewKind } from './kinds'

/**
 * What the preview of one file offers (M07 §6.1), decided from the file alone so every kind of
 * file answers the same questions and the frame (header, sidebar, page bar) never guesses:
 * - `body`: how the content is drawn. `pdf` in the PDF viewer, `pages` as the text the pipeline
 *   read (page by page), `image` as the picture, `raw` as the file's own text (a text file the
 *   pipeline has not read), `none` as a download.
 * - `sidebar`: page thumbnails, the headings, or none.
 * - `find`: where the find field looks: the PDF's own text, the read pages, or nowhere.
 * - `unit`: what one of its pages is called: a page of a PDF, a slide, or a part of anything
 *   the pipeline cut into pieces of about the same length (Word, Excel, text, web pages).
 * - `plain`: its read pages are plain text (shown as written, not as Markdown).
 * - `zoom`: the page bar zooms it (the text's size, for text read from the file).
 */
export type Viewer = {
  body: 'pdf' | 'pages' | 'image' | 'raw' | 'none'
  sidebar: 'thumbnails' | 'outline' | null
  find: 'pdf' | 'pages' | null
  unit: Unit
  plain: boolean
  zoom: boolean
  /**
   * Said above the body: the original is read from its source, which can't be reached now (the
   * body then shows what was read from it last time, if anything).
   */
  notice: 'unreachable' | null
}

export type Unit = 'page' | 'slide' | 'part'

type File = Pick<ItemOut, 'kind' | 'mime_type' | 'doc_status' | 'source_kind' | 'stored'> & {
  page_count?: ItemOut['page_count']
}

/** What one page of the read text is called, from the kind of file. */
export function unitOf(file: Pick<ItemOut, 'mime_type'>): Unit {
  const mime = file.mime_type ?? ''
  if (mime === 'application/pdf') return 'page'
  if (/presentationml|powerpoint/.test(mime)) return 'slide'
  return 'part'
}

/**
 * The viewer of `file` in `view` (a PDF can be shown as itself or as its read text). `failed`: the
 * original (a PDF shown as itself, a picture) could not be shown. Read from a source that can't
 * be reached, it falls back to its read text, if any, under a notice; otherwise its own error
 * state shows, with nothing (sidebar, find, zoom) waiting for it.
 */
export function viewerOf(
  file: File,
  view: 'original' | 'text',
  { failed = false }: { failed?: boolean } = {},
): Viewer {
  const kind = previewKind(file)
  const read = file.doc_status === 'ready'
  // Read, and nothing in it: just the empty state, no contents or find field to wait on.
  const blank = read && file.page_count === 0
  const offline = failed && file.source_kind !== null && !file.stored
  const unit = unitOf(file)
  const none: Viewer = {
    body: 'none',
    sidebar: null,
    find: null,
    unit,
    plain: false,
    zoom: false,
    notice: null,
  }
  const pages = (plain: boolean): Viewer =>
    blank
      ? { ...none, body: 'pages' }
      : { ...none, body: 'pages', sidebar: 'outline', find: 'pages', plain, zoom: true }
  switch (kind) {
    case 'pdf':
      if (view === 'text') return pages(false)
      if (offline) {
        return { ...(read ? pages(false) : none), notice: 'unreachable' }
      }
      // Failed for another reason: the viewer shows why.
      if (failed) return { ...none, body: 'pdf' }
      return { ...none, body: 'pdf', sidebar: 'thumbnails', find: 'pdf', zoom: true }
    case 'image':
      if (offline) return { ...none, notice: 'unreachable' }
      return { ...none, body: 'image', zoom: !failed }
    case 'document':
      return pages(false)
    case 'text':
    case 'markdown':
      // Read by the pipeline: its pages, so it can be found in, has contents and opens at a
      // search hit like any other read file. Plain text keeps its own line breaks and signs.
      if (read) return pages(file.mime_type === 'text/plain')
      return { ...none, body: 'raw' }
    default:
      return none
  }
}

/** "Page 3", "Slide 3", "Part 3": the label over one page of the read text. */
export function unitLabel(unit: Unit, page: number): string {
  if (unit === 'slide') return m.files_unit_slide({ page })
  if (unit === 'part') return m.files_unit_part({ page })
  return m.files_preview_page_label({ page })
}

/** "p. 3", "slides 3–4", "parts 3–4": where in a file a search hit or a source is. */
export function unitRange(unit: Unit, from: number, to: number): string {
  if (unit === 'slide')
    return from === to ? m.files_unit_slide({ page: from }) : m.files_unit_slides({ from, to })
  if (unit === 'part')
    return from === to ? m.files_unit_part({ page: from }) : m.files_unit_parts({ from, to })
  return from === to ? m.files_page_single({ page: from }) : m.files_page_range({ from, to })
}
