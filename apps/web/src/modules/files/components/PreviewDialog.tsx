import type { ItemOut } from '@semestra/api-client'
import {
  filesContentOptions,
  filesDocumentOutlineOptions,
  filesItemMarkSeenMutation,
} from '@semestra/api-client/react-query'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useParams } from '@tanstack/react-router'
import {
  AppWindow,
  ChevronDown,
  ChevronUp,
  CloudOff,
  Download,
  FileX,
  RotateCw,
  Search,
  type LucideIcon,
  SquareArrowOutUpRight,
  X,
} from 'lucide-react'
import { type ReactNode, Suspense, useEffect, useRef, useState } from 'react'
import { type Message, preload } from '@/app/extensions'
import { formatHotkey, useHotkey } from '@/app/hotkeys'
import { useExtensions } from '@/app/registry'
import { useUiPref } from '@/app/ui-pref'
import { AsyncBoundary } from '@/components/AsyncBoundary'
import { IconAction } from '@/components/IconAction'
import { useDebounced } from '@/hooks/use-debounced'
import { formatBytes } from '@/lib/format'
import { SEGMENT, SEGMENTED } from '@/lib/segmented'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/ui/alert'
import { Button } from '@/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/ui/dropdown-menu'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/ui/empty'
import { InputGroupAddon, InputGroupButton } from '@/ui/input-group'
import {
  Combobox,
  ComboboxContent,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  useComboboxAnchor,
} from '@/ui/combobox'
import { Kbd } from '@/ui/kbd'
import { Spinner } from '@/ui/spinner'
import { ToggleGroup, ToggleGroupItem } from '@/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/tooltip'
import { usePdfOccurrences, useTextOccurrences } from '../find'
import { searchTerms } from '../highlight'
import { fileKindName, opensInBrowser, previewKind } from '../kinds'
import { ESC_CLOSES } from '../preview-focus'
import { pdfOutline } from '../pdf-outline'
import { type PageTarget, pageTarget } from '../page-target'
import { PreviewHereContext } from '../preview-here'
import { contentUrl, useFileItem } from '../queries'
import { FILE_PREVIEW_PANELS, type FileItemAction, type FilePreviewPanel } from '../types'
import { type Viewer, viewerOf } from '../viewer'
import { DocumentText } from './DocumentText'
import { FileIcon } from './FileIcon'
import { ItemActionButton, useItemActions } from './ItemActions'
import { LazyPdfViewer } from './LazyPdfViewer'
import { PdfLoading } from './PdfLoading'
import { Markdown } from './Markdown'
import type { PdfPages } from './PdfViewer'
import { ImageViewer } from './ImageViewer'
import {
  NoOutline,
  PdfSidebar,
  PreviewOutline,
  SidebarSkeleton,
  type SidebarTab,
} from './PreviewPanels'
import { PagesLoading, PreviewEmpty, PreviewError } from './PreviewStates'
import { PRESSED } from '../preview-ui'
import { PreviewShell } from './PreviewShell'

// pdf.js is large; load it only when a PDF is opened.

/** What to show: a file, optionally a page in it and words to highlight (a search hit). */
export type PreviewTarget = { itemId: string; page?: number; terms?: readonly string[] }

/** A text file the pipeline has not read: its own text, as one sheet. */
function TextPreview({ item, markdown }: { item: ItemOut; markdown: boolean }) {
  const query = useQuery({
    ...filesContentOptions({
      path: { item_id: item.id },
      query: { disposition: 'inline' },
      parseAs: 'text',
    }),
    staleTime: Infinity,
    // Failing shows at once, with its own "Try again".
    retry: false,
  })
  if (query.isPending) return <PagesLoading />
  if (query.isError) {
    return (
      <PreviewError
        onRetry={() => void query.refetch()}
        download={contentUrl(item.id, 'attachment')}
      />
    )
  }
  const text = String(query.data)
  if (text.trim() === '') return <PreviewEmpty />
  // One sheet, like a page of any other file.
  return (
    <div className="min-h-0 flex-1 overflow-auto px-6 py-6">
      <div className="mx-auto max-w-3xl rounded-xl bg-background p-8 shadow-sm ring-1 ring-border">
        {markdown ? (
          <Markdown>{text}</Markdown>
        ) : (
          <pre className="font-sans text-sm whitespace-pre-wrap break-words">{text}</pre>
        )}
      </div>
    </div>
  )
}

function NoPreview({ item, programId }: { item: ItemOut; programId?: string }) {
  // The original lives elsewhere (an LMS page): opening it there comes first.
  const [first] = useItemActions(item)
  return (
    <Empty className="bg-background">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          {item.doc_status === 'unsupported' ? (
            <FileX aria-hidden />
          ) : (
            <FileIcon item={item} aria-hidden />
          )}
        </EmptyMedia>
        <EmptyTitle>{m.files_preview_unavailable()}</EmptyTitle>
        <EmptyDescription>{m.files_preview_unavailable_description()}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent className="flex-row justify-center">
        {first && programId ? (
          <ItemActionButton action={first} item={item} programId={programId} variant="default" />
        ) : null}
        <Button
          variant={first && programId ? 'outline' : 'default'}
          nativeButton={false}
          // oxlint-disable-next-line jsx-a11y/anchor-has-content -- the content arrives through `props`
          render={(props) => <a {...props} href={contentUrl(item.id, 'attachment')} download />}
        >
          {m.files_download()}
        </Button>
      </EmptyContent>
    </Empty>
  )
}

type View = 'original' | 'text'

/**
 * The file itself, drawn as its viewer says (`viewerOf`, M07 §6.1): the dialog decides the viewer
 * once, from the file, the view and whether the original failed, and the header, sidebar and this
 * body all follow that one answer.
 */
function PreviewBody({
  item,
  programId,
  viewer,
  attempt,
  target,
  currentHit,
  terms,
  onNavigate,
  onPageChange,
  tools,
  onPages,
  onFail,
  onRetry,
}: {
  item: ItemOut
  /** The find field's current match (`target`, once stepped to): marked apart from the others. */
  currentHit: PageTarget | null
  programId?: string
  viewer: Viewer
  /** Which attempt at reading the original this is; a new one reads it again. */
  attempt: number
  target: PageTarget
  terms: readonly string[]
  onNavigate: (page: number) => void
  onPageChange: (page: number) => void
  tools?: ReactNode
  onPages?: (pages: PdfPages | null) => void
  /** The original could not be shown. */
  onFail: () => void
  /** Read it again. */
  onRetry: () => void
}) {
  const kind = previewKind(item)
  const download = contentUrl(item.id, 'attachment')
  const notice =
    viewer.notice === 'unreachable' ? (
      // Read from its source, which can't be reached: what was read from it last time, if any.
      <Alert className="m-4 mb-0 w-auto">
        <CloudOff aria-hidden />
        <AlertTitle>{m.files_preview_unreachable({ source: item.source_name ?? '' })}</AlertTitle>
        {viewer.body === 'pages' ? (
          <AlertDescription>{m.files_preview_unreachable_description()}</AlertDescription>
        ) : null}
        <AlertAction>
          <Button size="sm" variant="outline" onClick={onRetry}>
            <RotateCw aria-hidden />
            {m.common_retry()}
          </Button>
        </AlertAction>
      </Alert>
    ) : null
  if (viewer.body === 'pages') {
    return (
      <>
        {notice}
        <DocumentText
          itemId={item.id}
          target={target}
          currentHit={currentHit}
          terms={terms}
          onNavigate={onNavigate}
          onPageChange={onPageChange}
          // Shown in place of an original that can't be read, it has no view to switch to.
          tools={notice ? undefined : tools}
          unit={viewer.unit}
          plain={viewer.plain}
          download={download}
        />
      </>
    )
  }
  if (notice) return notice
  if (viewer.body === 'pdf') {
    return (
      <Suspense fallback={<PdfLoading />}>
        <LazyPdfViewer
          key={attempt}
          url={contentUrl(item.id)}
          onFail={onFail}
          onRetry={onRetry}
          target={target}
          currentHit={currentHit}
          terms={terms}
          onPageChange={onPageChange}
          tools={tools}
          onPages={onPages}
          download={download}
        />
      </Suspense>
    )
  }
  if (viewer.body === 'image') {
    return (
      <ImageViewer
        key={attempt}
        src={contentUrl(item.id)}
        alt={item.display_name}
        onFail={onFail}
        onRetry={onRetry}
        download={download}
      />
    )
  }
  if (viewer.body === 'raw') {
    return <TextPreview item={item} markdown={kind === 'markdown'} />
  }
  return <NoPreview item={item} programId={programId} />
}

/** What the find field's list offers: asking Sem, or a passage of the file. */
/**
 * The find field over the file: finds every place the typed words occur in the file, like ⌘F in
 * a browser (the counter says which one is shown), and, when Sem can be asked about this file,
 * offers to ask Sem what was typed. Enter and Shift+Enter go to the next and previous place,
 * ⌘/Ctrl+Enter (or the row in the list) asks Sem. ⌘F focuses it; Esc closes the list, then
 * clears the field, before it closes the preview.
 */
function FindField({
  value,
  onChange,
  enabled,
  hits,
  loading,
  index,
  onStep,
  onAsk,
  askIcon: AskIcon,
}: {
  value: string
  onChange: (value: string) => void
  enabled: boolean
  /** How many places the words occur; null while nothing is being found. */
  hits: number | null
  loading: boolean
  /** The place last gone to; null before the first. */
  index: number | null
  onStep: (direction: 1 | -1) => void
  /** Asking Sem, when Sem can be asked about this file. */
  onAsk: (() => void) | null
  /** Sem's icon, as on its button in the header. */
  askIcon: LucideIcon | null
}) {
  const input = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  // A row picked in the list (↓) takes Enter; otherwise Enter steps through the places.
  const [highlighted, setHighlighted] = useState(false)
  // The list lines up with the whole field, not just its text box.
  const anchor = useComboboxAnchor()
  useHotkey('mod+f', () => input.current?.focus(), { enabled, allowInInputs: true })
  const typed = value.trim().length > 0
  const options = onAsk && typed ? ['ask'] : []
  const found = hits !== null && hits > 0
  const label = onAsk ? m.files_preview_find() : m.files_preview_find_only()
  return (
    <Combobox<string>
      items={options}
      filter={null}
      value={null}
      open={open && options.length > 0}
      onOpenChange={setOpen}
      onItemHighlighted={(item) => setHighlighted(item !== undefined)}
      inputValue={value}
      onInputValueChange={(next, details) => {
        if (details.reason === 'input-change') {
          onChange(next)
          setOpen(true)
        }
      }}
      itemToStringLabel={() => value}
      onValueChange={(option) => {
        setOpen(false)
        if (option === 'ask') onAsk?.()
      }}
    >
      {/* Its own Esc clears it and then closes the preview (`escapeCloses`). */}
      <div ref={anchor} className="w-full" {...{ [ESC_CLOSES]: '' }}>
        <ComboboxInput
          ref={input}
          showTrigger={false}
          aria-label={label}
          placeholder={label}
          className="w-full"
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              if (!onAsk || !typed) return
              event.preventDefault()
              event.preventBaseUIHandler()
              setOpen(false)
              onAsk()
            } else if (
              event.key === 'Enter' &&
              found &&
              !(open && highlighted) &&
              !event.nativeEvent.isComposing
            ) {
              // Going through the places: the list steps aside so the page shows.
              event.preventDefault()
              event.preventBaseUIHandler()
              setOpen(false)
              onStep(event.shiftKey ? -1 : 1)
            } else if (event.key === 'Escape' && value && !open) {
              event.preventDefault()
              event.stopPropagation()
              onChange('')
            }
          }}
        >
          <InputGroupAddon>
            <Search aria-hidden />
          </InputGroupAddon>
          <InputGroupAddon align="inline-end">
            {typed ? (
              <>
                {loading ? (
                  <Spinner />
                ) : hits !== null ? (
                  <span aria-live="polite" className="text-xs text-muted-foreground tabular-nums">
                    {!found
                      ? m.files_preview_no_hits()
                      : index === null
                        ? m.files_preview_hit_count({ count: hits })
                        : m.files_preview_hit_of({ index: index + 1, total: hits })}
                  </span>
                ) : null}
                <InputGroupButton
                  size="icon-xs"
                  aria-label={m.files_preview_previous_hit()}
                  disabled={!found}
                  onClick={() => onStep(-1)}
                >
                  <ChevronUp aria-hidden />
                </InputGroupButton>
                <InputGroupButton
                  size="icon-xs"
                  aria-label={m.files_preview_next_hit()}
                  disabled={!found}
                  onClick={() => onStep(1)}
                >
                  <ChevronDown aria-hidden />
                </InputGroupButton>
                <InputGroupButton
                  size="icon-xs"
                  aria-label={m.files_search_clear()}
                  onClick={() => {
                    onChange('')
                    input.current?.focus()
                  }}
                >
                  <X aria-hidden />
                </InputGroupButton>
              </>
            ) : (
              <Kbd>{formatHotkey('mod+f')}</Kbd>
            )}
          </InputGroupAddon>
        </ComboboxInput>
      </div>
      <ComboboxContent anchor={anchor}>
        <ComboboxList>
          {(option: string) => (
            <ComboboxItem key={option} value={option}>
              {AskIcon ? <AskIcon aria-hidden /> : null}
              <span className="min-w-0 flex-1 truncate">
                {m.files_preview_ask({ question: value.trim() })}
              </span>
              <Kbd>{formatHotkey('mod+enter')}</Kbd>
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  )
}

/**
 * Preview of a file (M07 §6.1); `target` null closes it. The dialog's header holds the sidebar
 * toggle, the file's name, the find field and the actions; the page bar floats over the bottom of
 * the file. The sidebar shows a PDF's pages as thumbnails, or the contents; Sem opens on the right.
 */
export function PreviewDialog({
  target,
  ...props
}: {
  target: PreviewTarget | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onOpenChangeComplete?: (open: boolean) => void
}) {
  const { programId } = useParams({ strict: false }) as { programId?: string }
  const item = useFileItem(target?.itemId)
  const data = item.data
  // A file new from its source is new until opened.
  const { mutate: markSeen } = useMutation(filesItemMarkSeenMutation())
  const unseen = props.open && data?.unseen ? data.id : null
  useEffect(() => {
    if (unseen) markSeen({ path: { item_id: unseen } })
  }, [unseen, markSeen])
  // The sidebar: the pages as thumbnails (a PDF shown as itself) or the contents.
  const [sidebarOpen, setSidebarOpen] = useUiPref('files.preview_contents', true)
  const [pdfPages, setPdfPages] = useState<PdfPages | null>(null)
  // What a PDF's sidebar shows: its pages or its contents (remembered across files).
  const [sidebarTab, setSidebarTab] = useUiPref<SidebarTab>('files.preview_sidebar', 'thumbnails')
  // The original (a PDF shown as itself, a picture) could not be shown, at which attempt at
  // reading it; "Try again" starts the next. The viewer follows (`viewerOf`).
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  // The panel on the right (`files.previewPanels`).
  const [panelId, setPanelId] = useUiPref<string | null>('files.preview_panel', null)

  // What the reader is doing in this file; a new target starts over.
  const [view, setView] = useState<View>('original')
  const [search, setSearch] = useState('')
  const [nav, setNav] = useState<PageTarget>(pageTarget(target?.page ?? 1))
  const [page, setPage] = useState(target?.page ?? 1)
  // The place last gone to; null until the first Enter after typing.
  const [hitIndex, setHitIndex] = useState<number | null>(null)
  const [question, setQuestion] = useState<{ text: string; key: number } | null>(null)
  // Opened with its button in this preview (not along with the file, because it was open
  // before): only then does it take the focus, so reading with the keyboard is not interrupted.
  const [openedHere, setOpenedHere] = useState(false)
  const [shown, setShown] = useState(target)
  if (target !== shown) {
    setShown(target)
    if (target) {
      setView('original')
      // Words it was opened for (a search hit) are in the find field, so their marks can be
      // counted, stepped through and cleared like any typed there.
      setSearch(target.terms?.join(' ') ?? '')
      setNav(pageTarget(target.page ?? 1))
      setPage(target.page ?? 1)
      setHitIndex(null)
      setQuestion(null)
      setOpenedHere(false)
      setFailed(false)
    }
  }
  const query = useDebounced(search, 300).trim()

  const kind = data ? previewKind(data) : 'none'
  const actions = useItemActions(data)
  // What this file offers (M07 §6.1): the sidebar, the find field and the page bar follow it.
  const viewer = data ? viewerOf(data, view, { failed }) : null
  // A PDF shown as itself lists its own bookmarks; without any, and in the text view, the
  // headings read from the file.
  const pdfContents = viewer?.sidebar === 'thumbnails' && sidebarTab === 'contents'
  const bookmarks = useQuery({
    queryKey: ['files', 'pdf-outline', data?.id, attempt],
    queryFn: () => pdfOutline(pdfPages!.doc),
    enabled: pdfContents && pdfPages !== null,
    // Never fails: unreadable bookmarks count as none.
    retry: false,
    staleTime: Infinity,
  })
  const readHeadings =
    viewer?.sidebar === 'outline' ||
    (pdfContents && bookmarks.data?.length === 0 && data?.doc_status === 'ready')
  const outline = useQuery({
    ...filesDocumentOutlineOptions({ path: { item_id: data?.id ?? '' } }),
    enabled: readHeadings,
    staleTime: Infinity,
  })
  const entries = viewer?.sidebar === 'outline' ? (outline.data?.entries ?? []) : []
  const contents = !pdfContents
    ? null
    : bookmarks.data === undefined
      ? null
      : bookmarks.data.length > 0
        ? bookmarks.data
        : !readHeadings
          ? []
          : (outline.data?.entries ?? null)
  // A PDF the pipeline has read can also be shown as that text.
  const switchable = kind === 'pdf' && data?.doc_status === 'ready' && Boolean(programId)
  // Finding goes through the text the view shows: what pdf.js reads from a PDF shown as itself,
  // or the text the pipeline read (M07 §6.1). It counts every place the words occur, like ⌘F
  // in a browser; finding related passages is Sem's.
  const pdfView = viewer?.find === 'pdf'
  const findable = Boolean(viewer?.find)
  const findTerms = findable ? searchTerms(query) : []
  const pdfFound = usePdfOccurrences(pdfView ? (pdfPages?.doc ?? null) : null, findTerms)
  const textFound = useTextOccurrences(
    viewer?.find === 'pages' ? data?.id : undefined,
    data?.page_count ?? 0,
    findTerms,
    viewer?.plain,
  )
  const hits = findTerms.length > 0 ? (pdfView ? pdfFound : textFound) : null
  const marks = new Set((hits ?? []).map((hit) => hit.page))
  // What is marked is what the find field holds, nothing else.
  const terms = findTerms
  const go = (to: number) => setNav(pageTarget(to))
  const goToHit = (index: number) => {
    const hit = hits?.[index]
    if (!hit) return
    setHitIndex(index)
    setNav(pageTarget(hit.page, hit.match))
  }
  const step = (direction: 1 | -1) => {
    if (!hits || hits.length === 0) return
    // The first step goes to the first (or, backwards, the last) place.
    const from = hitIndex ?? (direction === 1 ? -1 : 0)
    goToHit((from + direction + hits.length) % hits.length)
  }

  const panels = useExtensions<FilePreviewPanel>(FILE_PREVIEW_PANELS).filter(
    (p) => data && data.kind === 'file' && programId && (p.accepts?.(data) ?? true),
  )
  const panel = panels.find((p) => p.id === panelId && data && !p.unavailable?.(data))
  const togglePanel = (id: string) => {
    setOpenedHere(panelId !== id)
    setPanelId(panelId === id ? null : id)
  }
  // Sem, when it can be asked about this file: the find field's second use.
  const sem = panels.find((p) => data && !p.unavailable?.(data)) ?? null
  const ask = sem
    ? () => {
        setQuestion({ text: search.trim(), key: (question?.key ?? 0) + 1 })
        setPanelId(sem.id)
        setSearch('')
      }
    : null
  // The panel's code loads before it is shown (`preload`), the first time it is opened.
  const [loaded, setLoaded] = useState<string | null>(null)
  const shownPanel = panel ?? null
  useEffect(() => {
    if (!shownPanel) return
    let live = true
    void preload(shownPanel.Panel).then(() => {
      if (live) setLoaded(shownPanel.id)
    })
    return () => {
      live = false
    }
  }, [shownPanel])

  const viewSwitch = switchable ? (
    <ToggleGroup
      aria-label={m.files_preview_view()}
      value={[view]}
      onValueChange={(next: string[]) => {
        const picked = next[0]
        if (picked === 'original' || picked === 'text') {
          setView(picked)
          setFailed(false)
          go(page)
        }
      }}
      className={SEGMENTED}
    >
      <ToggleGroupItem value="original" className={SEGMENT}>
        {m.files_preview_view_original()}
      </ToggleGroupItem>
      <ToggleGroupItem value="text" className={SEGMENT}>
        {m.files_preview_view_text()}
      </ToggleGroupItem>
    </ToggleGroup>
  ) : null

  return (
    <PreviewShell
      {...props}
      title={data?.display_name ?? m.common_loading()}
      meta={
        data && data.kind === 'file'
          ? [
              fileKindName({
                name: data.original_name ?? data.display_name,
                mime_type: data.mime_type,
              }),
              formatBytes(data.size_bytes),
            ]
              .filter(Boolean)
              .join(' · ')
          : null
      }
      find={
        findable ? (
          <FindField
            value={search}
            onChange={(next) => {
              setSearch(next)
              setHitIndex(null)
            }}
            enabled={props.open}
            hits={hits?.length ?? null}
            loading={findTerms.length > 0 && hits === null}
            index={hitIndex}
            onStep={step}
            onAsk={ask}
            askIcon={sem?.icon ?? null}
          />
        ) : null
      }
      actions={
        data && data.kind === 'file' ? (
          <>
            {panels.map((p) => (
              <PanelButton
                key={p.id}
                panel={p}
                open={p === panel}
                unavailable={p.unavailable?.(data) ?? null}
                onClick={() => togglePanel(p.id)}
              />
            ))}
            <OpenElsewhere
              item={data}
              actions={programId ? actions : []}
              programId={programId ?? ''}
              inBrowser={opensInBrowser(kind)}
            />
            <IconAction
              label={m.files_download()}
              nativeButton={false}
              // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- IconAction gives it its label
              render={<a href={contentUrl(data.id, 'attachment')} download />}
            >
              <Download aria-hidden />
            </IconAction>
          </>
        ) : null
      }
      // Whether there is a sidebar is known from the file itself, not from what is read later,
      // so the header and the page stay where they are while the file loads.
      sidebar={
        viewer?.sidebar === 'thumbnails' ? (
          <PdfSidebar
            tab={sidebarTab}
            onTab={setSidebarTab}
            pages={pdfPages}
            page={page}
            marks={marks}
            onGo={go}
            contents={contents}
          />
        ) : viewer?.sidebar === 'outline' ? (
          outline.isPending ? (
            <SidebarSkeleton pages={false} />
          ) : entries.length > 0 ? (
            <PreviewOutline entries={entries} page={page} onOpen={go} />
          ) : (
            <NoOutline />
          )
        ) : null
      }
      sidebarOpen={sidebarOpen}
      onSidebarOpenChange={setSidebarOpen}
      aside={
        panel && data ? (
          <PreviewHereContext
            value={{
              itemId: data.id,
              open: (to, words) => {
                // A source chip's words go into the find field too.
                if (words) {
                  setSearch(words.join(' '))
                  setHitIndex(null)
                }
                go(to)
              },
            }}
          >
            {loaded === panel.id ? (
              <panel.Panel
                // Another file is another conversation: what the panel holds starts over.
                key={data.id}
                item={data}
                programId={programId ?? ''}
                focusInput={openedHere}
                question={question}
                onClose={() => togglePanel(panel.id)}
              />
            ) : null}
          </PreviewHereContext>
        ) : null
      }
      // Narrower windows narrow the panel down to 20rem; the file scales to what is left.
      asideClassName={panel ? 'w-[clamp(20rem,32%,26rem)]' : undefined}
    >
      {target ? (
        <AsyncBoundary query={item}>
          {(loaded) => (
            <PreviewBody
              key={`${loaded.id}:${view}`}
              item={loaded}
              programId={programId}
              target={nav}
              currentHit={hitIndex === null ? null : nav}
              terms={terms}
              onNavigate={go}
              onPageChange={setPage}
              tools={viewSwitch}
              onPages={setPdfPages}
              viewer={viewerOf(loaded, view, { failed })}
              attempt={attempt}
              onFail={() => setFailed(true)}
              onRetry={() => {
                setFailed(false)
                setAttempt(attempt + 1)
              }}
            />
          )}
        </AsyncBoundary>
      ) : null}
    </PreviewShell>
  )
}

/** Shows or hides a panel beside the file (`files.previewPanels`), like the contents button. */
function PanelButton({
  panel,
  open,
  unavailable,
  onClick,
}: {
  panel: FilePreviewPanel
  open: boolean
  /** Why it cannot be used for this file now; the tooltip says so. */
  unavailable: Message | null
  onClick: () => void
}) {
  return (
    <IconAction
      label={panel.label()}
      tooltip={unavailable?.()}
      aria-pressed={open}
      // Focusable while disabled, so the reason stays reachable from the keyboard.
      disabled={unavailable !== null}
      focusableWhenDisabled
      className={cn(PRESSED, 'aria-disabled:opacity-50')}
      onClick={onClick}
    >
      <panel.icon aria-hidden />
    </IconAction>
  )
}

/**
 * Where else the previewed file opens: a new tab (what the browser can show) and what other
 * modules add (`files.itemActions`, e.g. the file on its platform). Always one icon button in the
 * same place: one entry opens directly (named in its tooltip), more are its menu, so two
 * look-alike "open" icons never sit side by side.
 */
function OpenElsewhere({
  item,
  actions,
  programId,
  inBrowser,
}: {
  item: ItemOut
  actions: readonly FileItemAction[]
  programId: string
  inBrowser: boolean
}) {
  const [only] = actions
  if ((inBrowser ? 1 : 0) + actions.length > 1) {
    return <OpenMenu item={item} actions={actions} programId={programId} inBrowser={inBrowser} />
  }
  if (only) {
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => void only.run({ programId, item })}
            />
          }
        >
          <only.icon aria-hidden />
          <span className="sr-only">
            <only.Label programId={programId} item={item} />
          </span>
        </TooltipTrigger>
        <TooltipContent>
          <only.Label programId={programId} item={item} />
        </TooltipContent>
      </Tooltip>
    )
  }
  if (!inBrowser) return null
  return (
    <IconAction
      label={m.files_open_new_tab()}
      nativeButton={false}
      // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- IconAction gives it its label
      render={<a href={contentUrl(item.id)} target="_blank" rel="noopener noreferrer" />}
    >
      <SquareArrowOutUpRight aria-hidden />
    </IconAction>
  )
}

function OpenMenu({
  item,
  actions,
  programId,
  inBrowser,
}: {
  item: ItemOut
  actions: readonly FileItemAction[]
  programId: string
  inBrowser: boolean
}) {
  return (
    <DropdownMenu>
      <IconAction label={m.files_open_in()} render={<DropdownMenuTrigger />}>
        <SquareArrowOutUpRight aria-hidden />
      </IconAction>
      <DropdownMenuContent align="end">
        {inBrowser ? (
          <DropdownMenuItem
            render={(props) => (
              // oxlint-disable-next-line jsx-a11y/anchor-has-content -- the content arrives through `props`
              <a {...props} href={contentUrl(item.id)} target="_blank" rel="noopener noreferrer" />
            )}
          >
            <AppWindow aria-hidden />
            {m.files_open_new_tab()}
          </DropdownMenuItem>
        ) : null}
        {actions.map((action) => (
          <DropdownMenuItem key={action.id} onClick={() => void action.run({ programId, item })}>
            <action.icon aria-hidden />
            <action.Label programId={programId} item={item} />
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
