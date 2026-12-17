import { cjk } from '@streamdown/cjk'
import { code } from '@streamdown/code'
import { createMathPlugin } from '@streamdown/math'
import { useRouter } from '@tanstack/react-router'
import 'katex/dist/katex.min.css'
import { type ComponentProps, createContext, type ReactNode, useContext } from 'react'
import {
  type Components,
  defaultRehypePlugins,
  Streamdown,
  type StreamdownProps,
  type StreamdownTranslations,
} from 'streamdown'
import { preload } from '@/app/extensions'
import { cn } from '@/lib/utils'
import { useCitationOpen } from '@/modules/files/citation-open'
import { PreviewDialog } from '@/modules/files/preview'
import { useFileItem } from '@/modules/files/queries'
import { unitOf, unitRange } from '@/modules/files/viewer'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { ScrollArea, ScrollBar } from '@/ui/scroll-area'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/ui/hover-card'
import type { Citation } from '../stream'
import { mermaid } from './lazy-mermaid'
import { escapeCurrency } from './math-dollars'
import { CITE_HREF, linkCitations, type MarkdownProps } from './Markdown'
import { OnDemand } from '@/components/OnDemand'

function citationTitle(citation: Citation): string {
  return citation.title ?? citation.name ?? m.assistant_citation_untitled()
}

/**
 * A quoted source in the sentence (AI Elements "Inline Citation"): its title and words on hover.
 * A file's badge opens the file at the cited page (`useCitationOpen`); a conversation's goes to
 * the app.
 */
function CitationBadge({ citation, children }: { citation: Citation; children: ReactNode }) {
  const snippet = citation.snippet ?? citation.text
  const { parsed, open, inPlace, preview } = useCitationOpen(citation.id)
  const prepare = () => preload(PreviewDialog)
  return (
    <>
      <HoverCard>
        <HoverCardTrigger
          delay={10}
          closeDelay={100}
          onMouseEnter={prepare}
          onFocus={prepare}
          render={
            <Button
              variant="secondary"
              size="xs"
              className="mx-0.5 h-4 min-w-4 px-1 align-text-top text-[10px] tabular-nums"
              aria-label={citationTitle(citation)}
              onClick={open ?? undefined}
            />
          }
        >
          {children}
        </HoverCardTrigger>
        <HoverCardContent className="flex w-72 flex-col gap-1">
          <div className="font-medium">{citationTitle(citation)}</div>
          {parsed ? <CitedPages itemId={parsed.itemId} from={parsed.from} to={parsed.to} /> : null}
          {snippet ? <Snippet text={snippet} /> : null}
          {citation.url ? (
            <AppLink
              href={citation.url}
              className="text-xs text-muted-foreground underline-offset-4 hover:underline"
            >
              {m.assistant_citation_open()}
            </AppLink>
          ) : open ? (
            <button
              type="button"
              onClick={open}
              className="w-fit cursor-pointer text-xs text-muted-foreground underline-offset-4 hover:underline"
            >
              {m.assistant_citation_open_file()}
            </button>
          ) : null}
        </HoverCardContent>
      </HoverCard>
      {inPlace ? null : preview.target ? (
        <OnDemand open={preview.props.open} onFailed={() => preview.props.onOpenChange(false)}>
          <PreviewDialog target={preview.target} {...preview.props} />
        </OnDemand>
      ) : null}
    </>
  )
}

/** "Page 3", or the file's own unit ("slide 3") once the file is known. */
function CitedPages({ itemId, from, to }: { itemId: string; from: number; to: number }) {
  const item = useFileItem(itemId)
  // Once the file is known, so the label does not change from "page" to "slide" under the reader.
  if (!item.data) return null
  return (
    <div className="text-xs text-muted-foreground tabular-nums">
      {unitRange(unitOf(item.data), from, to)}
    </div>
  )
}

/**
 * The quoted words as the file wrote them: formulas and emphasis drawn, not shown as source, in
 * one run of text (headings, tables, lists and code a file's words may hold read as plain text),
 * so the card keeps its width and four lines hold.
 */
function Snippet({ text }: { text: string }) {
  return (
    <Streamdown
      className={cn(
        RESPONSE,
        'line-clamp-4 text-xs leading-normal text-muted-foreground [&_.katex-display]:inline [&_.katex-display]:m-0',
      )}
      plugins={SNIPPET_PLUGINS}
      controls={false}
      linkSafety={LINK_SAFETY}
      components={SNIPPET_COMPONENTS}
      disallowedElements={SNIPPET_UNWRAPPED}
      unwrapDisallowed
    >
      {escapeCurrency(text)}
    </Streamdown>
  )
}

const LINK_CLASS = 'font-medium text-primary underline-offset-4 hover:underline'

/** A link to a page of the app (such as an earlier conversation) stays in the app. */
function AppLink({
  href,
  className = LINK_CLASS,
  children,
}: {
  href: string
  className?: string
  children: ReactNode
}) {
  const router = useRouter()
  if (!href.startsWith('/') || href.startsWith('//')) {
    return (
      <a href={href} className={className} target="_blank" rel="noreferrer">
        {children}
      </a>
    )
  }
  return (
    <a
      href={href}
      className={className}
      onClick={(event) => {
        event.preventDefault()
        router.history.push(href)
      }}
    >
      {children}
    </a>
  )
}

// The conversation's citations reach the links through context, so `COMPONENTS` stays one object
// and the renderer keeps the blocks it already drew instead of rebuilding them on every token.
const Citations = createContext<ReadonlyMap<string, Citation>>(new Map())

function Link({ href, children }: ComponentProps<'a'>) {
  const citations = useContext(Citations)
  if (href?.startsWith(CITE_HREF)) {
    const citation = citations.get(decodeURIComponent(href.slice(CITE_HREF.length)))
    return citation ? <CitationBadge citation={citation}>{children}</CitationBadge> : null
  }
  return <AppLink href={href ?? ''}>{children}</AppLink>
}

/**
 * Only images from this app load by themselves. Any other address could carry data out (an
 * instruction planted in a page or file asking for "an image" with the user's grades in its URL),
 * so it shows as a link named by its description instead.
 */
function Image({ src, alt }: ComponentProps<'img'>) {
  const url = typeof src === 'string' ? src : ''
  if (url.startsWith('/') && !url.startsWith('//')) {
    return <img src={url} alt={alt ?? ''} loading="lazy" className="my-2 max-w-full rounded-lg" />
  }
  return (
    <a href={url} className={LINK_CLASS} target="_blank" rel="noreferrer">
      {alt || url}
    </a>
  )
}

/**
 * A table scrolls sideways in a shadcn `ScrollArea` (a slim bar that overlays, as elsewhere in
 * the app) instead of the browser's own bar. This replaces Streamdown's table wrapper, whose
 * frame and toolbar the answer does not use (`CONTROLS.table` is off).
 */
function Table({ children, className }: ComponentProps<'table'>) {
  return (
    <div data-streamdown="table-wrapper" className="my-3">
      <ScrollArea className="rounded-md border border-border bg-background">
        {/* Room below the last row for the scroll bar, which overlays the content. */}
        <div className="pb-2.5">
          <table data-streamdown="table" className={cn('divide-y divide-border', className)}>
            {children}
          </table>
        </div>
        <ScrollBar orientation="horizontal" />
      </ScrollArea>
    </div>
  )
}

// Quoted words are plain text in the card: a link inside one is not followed from there.
const SNIPPET_COMPONENTS = {
  a: ({ children }: ComponentProps<'a'>) => <>{children}</>,
  p: ({ children }: ComponentProps<'p'>) => <span>{children} </span>,
} as Components
const SNIPPET_UNWRAPPED = [
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'blockquote',
  'ul',
  'ol',
  'li',
  'img',
  'hr',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
]
// Single `$…$` is a formula too: answers write inline math that way.
const MATH = createMathPlugin({ singleDollarTextMath: true })
const PLUGINS = { cjk, code, math: MATH, mermaid }
// Quoted words need no code highlighting or diagrams.
const SNIPPET_PLUGINS = { cjk, math: MATH }
// `Components`' string index signature rejects any typed override; `a` gets real anchor props.
const COMPONENTS = { a: Link, img: Image, table: Table } as Components
// HTML in an answer shows as text, as quoted pages and files may carry it (no `raw`); links and
// images the hardening step refuses keep their text, without an English "[blocked]" note.
const [harden, hardenOptions] = defaultRehypePlugins.harden as [never, object]
const REHYPE_PLUGINS: StreamdownProps['rehypePlugins'] = [
  defaultRehypePlugins.sanitize!,
  [harden, { ...hardenOptions, linkBlockPolicy: 'text-only', imageBlockPolicy: 'text-only' }],
]
// Copying code and diagrams is the one tool an answer offers: no table toolbar, downloads, full
// screen or line numbers, as before Streamdown.
const CONTROLS = {
  table: false,
  code: { copy: true, download: false },
  mermaid: { copy: true, download: false, fullscreen: false, panZoom: false },
  image: false,
}
// What AI Elements' `MessageResponse` gives Streamdown: no space above the first block or below
// the last.
const RESPONSE = 'size-full [&>*:first-child]:mt-0 [&>*:last-child]:mb-0'
// Headings stay at the answer's size and differ by weight and spacing, as in other assistants.
// Code blocks and tables draw one frame each (Streamdown nests a second one inside), and a table
// keeps each cell on its words, scrolling sideways in a narrow panel instead of breaking "2 小时".
// These rules reach Streamdown's own markup by its `data-streamdown` names (code-block,
// code-block-header, code-block-body, table-wrapper); `Markdown.test.tsx` checks they still exist.
const ANSWER = [
  'space-y-2 text-sm leading-relaxed wrap-break-word [&_li]:py-0.5',
  '[&_h1]:mt-5 [&_h1]:mb-1.5 [&_h1]:text-base [&_h1]:font-semibold',
  '[&_h2]:mt-4 [&_h2]:mb-1 [&_h2]:text-[0.9375rem] [&_h2]:font-semibold',
  '[&_h3]:mt-3 [&_h3]:mb-1 [&_h3]:text-sm [&_h3]:font-semibold',
  '[&_h4]:mt-3 [&_h4]:mb-0.5 [&_h4]:text-sm [&_h4]:font-semibold [&_h4]:text-muted-foreground',
  '[&_h5]:mt-2 [&_h5]:text-sm [&_h5]:font-semibold [&_h5]:text-muted-foreground [&_h6]:mt-2 [&_h6]:text-sm [&_h6]:font-semibold [&_h6]:text-muted-foreground',
  '[&_[data-streamdown=code-block]]:my-3 [&_[data-streamdown=code-block]]:gap-0 [&_[data-streamdown=code-block]]:overflow-hidden [&_[data-streamdown=code-block]]:p-0',
  '[&_[data-streamdown=code-block-header]]:px-3 [&_[data-streamdown=code-block-header]]:pt-2',
  '[&_[data-streamdown=code-block-body]]:rounded-none [&_[data-streamdown=code-block-body]]:border-0 [&_[data-streamdown=code-block-body]]:bg-transparent [&_[data-streamdown=code-block-body]]:px-3 [&_[data-streamdown=code-block-body]]:py-2',
  '[&_table]:w-max [&_table]:min-w-full [&_td]:px-3 [&_td]:py-1.5 [&_td]:[word-break:keep-all] [&_th]:px-3 [&_th]:py-1.5 [&_th]:[word-break:keep-all]',
].join(' ')

// Links are handled by `Link` (in the app, citations, or a new tab), without a warning dialog.
const LINK_SAFETY = { enabled: false }

function translations(): Partial<StreamdownTranslations> {
  return {
    close: m.assistant_md_close(),
    copied: m.assistant_md_copied(),
    copyCode: m.assistant_md_copy_code(),
    copyLink: m.assistant_md_copy_link(),
    copyTable: m.assistant_md_copy_table(),
    copyTableAsCsv: m.assistant_md_copy_table_as_csv(),
    copyTableAsMarkdown: m.assistant_md_copy_table_as_markdown(),
    copyTableAsTsv: m.assistant_md_copy_table_as_tsv(),
    downloadDiagram: m.assistant_md_download_diagram(),
    downloadDiagramAsMmd: m.assistant_md_download_diagram_as_mmd(),
    downloadDiagramAsPng: m.assistant_md_download_diagram_as_png(),
    downloadDiagramAsSvg: m.assistant_md_download_diagram_as_svg(),
    downloadFile: m.assistant_md_download_file(),
    downloadImage: m.assistant_md_download_image(),
    downloadTable: m.assistant_md_download_table(),
    downloadTableAsCsv: m.assistant_md_download_table_as_csv(),
    downloadTableAsMarkdown: m.assistant_md_download_table_as_markdown(),
    errorMermaid: m.assistant_md_error_mermaid(),
    exitFullscreen: m.assistant_md_exit_fullscreen(),
    externalLinkWarning: m.assistant_md_external_link_warning(),
    imageNotAvailable: m.assistant_md_image_not_available(),
    mermaidAriaLabel: m.assistant_md_mermaid_aria_label(),
    mermaidFormatMmd: m.assistant_md_mermaid_format_mmd(),
    mermaidFormatPng: m.assistant_md_mermaid_format_png(),
    mermaidFormatSvg: m.assistant_md_mermaid_format_svg(),
    openExternalLink: m.assistant_md_open_external_link(),
    openLink: m.assistant_md_open_link(),
    resetView: m.assistant_md_reset_view(),
    tableFormatCsv: m.assistant_md_table_format_csv(),
    tableFormatMarkdown: m.assistant_md_table_format_markdown(),
    tableFormatTsv: m.assistant_md_table_format_tsv(),
    viewFullscreen: m.assistant_md_view_fullscreen(),
    zoomIn: m.assistant_md_zoom_in(),
    zoomOut: m.assistant_md_zoom_out(),
  }
}

/**
 * The answer rendered by Streamdown, as AI Elements' `MessageResponse` does (its classes are the
 * first ones here); not through it, as it puts Mermaid in this code (`lazy-mermaid.ts`).
 * `Markdown` loads it on demand.
 */
export default function Response({ text, citations, streaming, className }: MarkdownProps) {
  return (
    <Citations value={citations}>
      <Streamdown
        className={cn(RESPONSE, ANSWER, className)}
        components={COMPONENTS}
        plugins={PLUGINS}
        rehypePlugins={REHYPE_PLUGINS}
        controls={CONTROLS}
        lineNumbers={false}
        linkSafety={LINK_SAFETY}
        translations={translations()}
        isAnimating={streaming}
      >
        {linkCitations(escapeCurrency(text), citations)}
      </Streamdown>
    </Citations>
  )
}
