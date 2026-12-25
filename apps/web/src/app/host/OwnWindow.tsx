import type { ReactNode } from 'react'
import { preload, preloadableNamed } from '@/app/extensions'
import { LazyPdfViewer } from '@/modules/files/components/LazyPdfViewer'

const SettingsWindow = preloadableNamed(
  () => import('@/app/settings/SettingsWindow'),
  'SettingsWindow',
)
const PreviewWindow = preloadableNamed(
  () => import('@/modules/files/components/PreviewWindow'),
  'PreviewWindow',
)
const FilePreviewWindow = preloadableNamed(
  () => import('@/modules/plugin-canvas-tab/views/FilePreviewWindow'),
  'FilePreviewWindow',
)
const TodayPanel = preloadableNamed(
  () => import('@/modules/desktop/today/TodayPanel'),
  'TodayPanel',
)

type Params = { id?: string; programId?: string; courseId?: string }

/** By the kind in the address: the component to load, and what it shows. */
const PAGES: Record<string, { part: unknown; page: (params: Params) => ReactNode } | undefined> = {
  settings: { part: SettingsWindow, page: () => <SettingsWindow /> },
  today: { part: TodayPanel, page: ({ programId = '' }) => <TodayPanel programId={programId} /> },
  file: { part: PreviewWindow, page: ({ id = '' }) => <PreviewWindow itemId={id} /> },
  'canvas-file': {
    part: FilePreviewWindow,
    page: ({ id = '', programId = '', courseId = '' }) => (
      <FilePreviewWindow fileId={id} programId={programId} courseId={courseId} />
    ),
  },
}

/**
 * Loads the page's code before it renders, from its route's loader: rendered without it, React
 * would keep the empty window up for at least 300 ms. The spare window, which any page but the
 * panel's may take, loads theirs without waiting for it.
 */
export async function preloadOwnWindow(kind: string): Promise<void> {
  if (kind === 'spare') {
    for (const part of [SettingsWindow, PreviewWindow, FilePreviewWindow, LazyPdfViewer])
      void preload(part)
    return
  }
  await preload(PAGES[kind]?.part)
}

/** The page of a window of its own, by its address (M19 §6); the spare one shows nothing. */
export function OwnWindow({ kind, ...params }: { kind: string } & Params) {
  return PAGES[kind]?.page(params) ?? null
}
