import { type FileMeta, lmsFileContent, lmsFileSaveToCourse } from '@semestra/api-client'
import { lmsFileGetOptions, lmsFilePreviewOptions } from '@semestra/api-client/react-query'
import { useQuery } from '@tanstack/react-query'
import { Download, FileQuestion, FolderInput } from 'lucide-react'
import { type ReactNode, Suspense, useState } from 'react'
import { toast } from 'sonner'
import type { DialogTargetProps } from '@/lib/dialog-target'
import { errorCode, toastError } from '@/lib/errors'
import { formatBytes } from '@/lib/format'
import { useUiPref } from '@/app/ui-pref'
import { LazyPdfThumbnails } from '@/modules/files/components/LazyPdfThumbnails'
import { LazyPdfViewer } from '@/modules/files/components/LazyPdfViewer'
import type { PdfPages } from '@/modules/files/components/PdfViewer'
import { NoPages, SidebarSkeleton } from '@/modules/files/components/PreviewPanels'
import { type PageTarget, pageTarget } from '@/modules/files/page-target'
import { PdfLoading } from '@/modules/files/components/PdfLoading'
import { Markdown } from '@/modules/files/components/Markdown'
import { m } from '@/paraglide/messages'
import { PreviewShell } from '@/modules/files/components/PreviewShell'
import { fileKindName } from '@/modules/files/kinds'
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@/ui/empty'
import { Skeleton } from '@/ui/skeleton'
import { CanvasBoundary } from '../CanvasBoundary'
import { useCanvasPage } from '../context'
import { fileContentUrl } from '@/modules/lms/content/file-url'
import { IconAction } from '@/components/IconAction'
import { LockNote } from './common'

/** What the browser shows inline; the backend streams anything else as a download (M09). */
const IMAGE = /^image\/(png|jpeg|gif|webp)$/
const FRAME = new Set(['text/plain'])
/** Read on the server (M07's parser) and shown as text: Office files, CSV, Markdown. */
const AS_TEXT = new Set([
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/csv',
  'text/markdown',
])
const AS_TEXT_NAME = /\.(docx|pptx|xlsx|csv|md)$/i
const NO_MARKS = new Set<number>()

function previewKind(file: { name: string; mime_type?: string | null }) {
  const mime = file.mime_type ?? ''
  if (mime === 'application/pdf') return 'pdf'
  if (IMAGE.test(mime)) return 'image'
  if (FRAME.has(mime)) return 'frame'
  if (AS_TEXT.has(mime) || AS_TEXT_NAME.test(file.name)) return 'text'
  return null
}

/** The text of an Office file, page by page (slides, sheets), read by the server. */
function TextPreview({ fileId }: { fileId: string }) {
  const { courseId } = useCanvasPage()
  const preview = useQuery(
    lmsFilePreviewOptions({ path: { course_id: courseId, file_id: fileId } }),
  )
  return (
    <CanvasBoundary query={preview}>
      {(p) => {
        const label =
          p.kind === 'pptx'
            ? m.canvas_tab_preview_slide
            : p.kind === 'xlsx'
              ? m.canvas_tab_preview_sheet
              : m.canvas_tab_preview_page
        return (
          <div className="min-h-0 flex-1 overflow-auto">
            <div className="mx-auto max-w-3xl space-y-4 p-6">
              <p className="text-xs text-muted-foreground">{m.canvas_tab_preview_text_only()}</p>
              {p.pages.map((page, i) => (
                // Pages have no id; their order never changes.
                // oxlint-disable-next-line react/no-array-index-key
                <section
                  key={i}
                  className="space-y-2 rounded-xl bg-background p-6 shadow-sm ring-1 ring-border"
                >
                  {p.pages.length > 1 ? (
                    <h3 className="text-xs font-medium text-muted-foreground">
                      {label({ number: i + 1 })}
                    </h3>
                  ) : null}
                  <Markdown>{page}</Markdown>
                </section>
              ))}
              {p.truncated ? (
                <p className="text-xs text-muted-foreground">
                  {m.canvas_tab_preview_truncated({ count: p.pages.length })}
                </p>
              ) : null}
            </div>
          </div>
        )
      }}
    </CanvasBoundary>
  )
}

/**
 * An inline preview loads the file in an `<img>` or `<iframe>`, which can't tell a failed load:
 * the proxy is asked first whether the file opens (`check`, no content), so a locked file or an
 * unreachable Canvas shows the same message as the other reads instead of an error page.
 */
/** Whether the platform will hand over the file's content (`ContentCheck`, the sidebar). */
function contentCheckOptions(courseId: string, fileId: string) {
  return {
    queryKey: ['canvas-tab', 'content-check', courseId, fileId],
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      await lmsFileContent({
        path: { course_id: courseId, file_id: fileId },
        query: { check: true },
        signal,
        throwOnError: true,
      })
      return true
    },
    retry: false,
    staleTime: 5 * 60_000,
  }
}

function ContentCheck({ file, children }: { file: FileMeta; children: ReactNode }) {
  const { courseId } = useCanvasPage()
  const check = useQuery({
    ...contentCheckOptions(courseId, file.external_id),
    enabled: !file.locked,
  })
  if (file.locked) return <LockNote title={m.canvas_tab_item_locked()} />
  return (
    <CanvasBoundary
      query={check}
      skeleton={<Skeleton className="m-6 min-h-64 flex-1 rounded-lg" />}
    >
      {() => children}
    </CanvasBoundary>
  )
}

/** "Save in Semestra": the file keeps a copy in the course's files (M07), the one it
 * already has there or a new one, and keeps following the platform like the course's own. */
function useSaveToCourse(fileId: string, name: string) {
  const { courseId } = useCanvasPage()
  const [saving, setSaving] = useState(false)
  const save = () => {
    setSaving(true)
    lmsFileSaveToCourse({
      path: { course_id: courseId, file_id: fileId },
      body: {},
      throwOnError: true,
    })
      .then(
        ({ data }) => {
          // Not stored yet: a copy of a file already in the course's files is being stored in
          // place, and the status bar shows that job (and its failure).
          if (data.stored) toast.success(m.canvas_tab_file_saved({ name: data.name || name }))
        },
        (error: unknown) => {
          if (errorCode(error) === 'lms.feature_unsupported') {
            toast.error(m.canvas_tab_file_save_unavailable())
          } else toastError(error)
        },
      )
      .then(
        () => setSaving(false),
        () => setSaving(false),
      )
  }
  return { saving, save }
}

/** Download and save buttons of a file; its name opens the preview. */
export function FileActions({ fileId, name }: { fileId: string; name: string }) {
  const { courseId } = useCanvasPage()
  const { saving, save } = useSaveToCourse(fileId, name)
  return (
    <div className="flex shrink-0 items-center">
      <IconAction
        label={m.canvas_tab_file_download({ name })}
        tooltip={m.canvas_tab_file_download_short()}
        nativeButton={false}
        // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- labelled by `label`
        render={<a href={fileContentUrl(courseId, fileId, true)} download={name} />}
      >
        <Download aria-hidden />
      </IconAction>
      <IconAction
        label={m.canvas_tab_file_save({ name })}
        tooltip={m.canvas_tab_file_save_short()}
        disabled={saving}
        onClick={save}
      >
        <FolderInput aria-hidden />
      </IconAction>
    </div>
  )
}

/** The preview of a Canvas file opened from a module or a link in a page; the same frame as the
 * course files preview (M07 §6.1), with "Save in Semestra" among the actions. */
export function FilePreviewDialog({
  fileId: shown,
  ...props
}: { fileId: string | null } & DialogTargetProps) {
  const { courseId } = useCanvasPage()
  const meta = useQuery({
    ...lmsFileGetOptions({ path: { course_id: courseId, file_id: shown ?? '' } }),
    enabled: shown !== null,
  })
  const name = meta.data?.name ?? ''
  const { saving, save } = useSaveToCourse(shown ?? '', name)
  const size = meta.data?.size_bytes
  // A PDF's pages as thumbnails beside it, as in the course files preview.
  const [sidebarOpen, setSidebarOpen] = useUiPref('files.preview_contents', true)
  const [pdfPages, setPdfPages] = useState<PdfPages | null>(null)
  const [pdfFailed, setPdfFailed] = useState(false)
  const [nav, setNav] = useState<PageTarget>(pageTarget(1))
  const [page, setPage] = useState(1)
  const [opened, setOpened] = useState(shown)
  if (shown !== opened) {
    setOpened(shown)
    setNav(pageTarget(1))
    setPage(1)
    setPdfFailed(false)
  }
  const isPdf = meta.data ? previewKind(meta.data) === 'pdf' : false
  // Read by the preview too (from the same cache): a file the platform won't hand over has no pages.
  const check = useQuery({
    ...contentCheckOptions(courseId, meta.data?.external_id ?? ''),
    enabled: isPdf && meta.data?.locked === false,
  })
  const noPages = meta.data?.locked === true || check.isError || pdfFailed
  const details = [
    meta.data ? fileKindName(meta.data) : null,
    size == null ? null : formatBytes(size),
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <PreviewShell
      {...props}
      title={name || m.common_loading()}
      meta={details}
      sidebar={
        isPdf ? (
          noPages ? (
            <NoPages />
          ) : pdfPages ? (
            <Suspense fallback={<SidebarSkeleton pages />}>
              <LazyPdfThumbnails
                pages={pdfPages}
                page={page}
                marks={NO_MARKS}
                onGo={(to) => setNav(pageTarget(to))}
              />
            </Suspense>
          ) : (
            <SidebarSkeleton pages />
          )
        ) : null
      }
      sidebarOpen={sidebarOpen}
      onSidebarOpenChange={setSidebarOpen}
      actions={
        shown ? (
          <>
            <IconAction
              label={m.canvas_tab_file_save_short()}
              disabled={!meta.data || saving}
              onClick={save}
            >
              <FolderInput aria-hidden />
            </IconAction>
            <IconAction
              label={m.canvas_tab_file_download_short()}
              nativeButton={false}
              render={
                // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- IconAction gives it its label
                <a href={fileContentUrl(courseId, shown, true)} download={name || undefined} />
              }
            >
              <Download aria-hidden />
            </IconAction>
          </>
        ) : null
      }
    >
      {shown ? (
        <CanvasBoundary query={meta}>
          {(file) => (
            <PreviewBody
              file={file}
              target={nav}
              onPageChange={setPage}
              onPages={setPdfPages}
              onFail={() => setPdfFailed(true)}
            />
          )}
        </CanvasBoundary>
      ) : null}
    </PreviewShell>
  )
}

function PreviewBody({
  file,
  target,
  onPageChange,
  onPages,
  onFail,
}: {
  file: FileMeta
  target: PageTarget
  onPageChange: (page: number) => void
  onPages: (pages: PdfPages | null) => void
  onFail: () => void
}) {
  const { courseId } = useCanvasPage()
  const src = fileContentUrl(courseId, file.external_id)
  const kind = previewKind(file)
  if (kind === 'pdf') {
    return (
      <ContentCheck file={file}>
        <Suspense fallback={<PdfLoading />}>
          <LazyPdfViewer
            url={src}
            target={target}
            onPageChange={onPageChange}
            onPages={onPages}
            onFail={onFail}
          />
        </Suspense>
      </ContentCheck>
    )
  }
  if (kind === 'image') {
    return (
      <ContentCheck file={file}>
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-6">
          <img src={src} alt={file.name} className="max-h-full max-w-full" />
        </div>
      </ContentCheck>
    )
  }
  if (kind === 'frame') {
    return (
      <ContentCheck file={file}>
        {/* The API serves it with `Content-Security-Policy: default-src 'none'`. */}
        {/* oxlint-disable-next-line react/iframe-missing-sandbox */}
        <iframe src={src} title={file.name} className="min-h-0 flex-1 bg-background" />
      </ContentCheck>
    )
  }
  if (kind === 'text') return <TextPreview fileId={file.external_id} />
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <FileQuestion aria-hidden />
        </EmptyMedia>
        <EmptyTitle>{m.canvas_tab_file_no_preview()}</EmptyTitle>
      </EmptyHeader>
    </Empty>
  )
}
