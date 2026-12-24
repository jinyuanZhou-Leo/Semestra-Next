import { Suspense } from 'react'
import { preloadableNamed } from '@/app/extensions'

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

/** The page of a window of its own, by its address (M19 §6). */
export function OwnWindow({
  kind,
  id = '',
  programId = '',
  courseId = '',
}: {
  kind: string
  id?: string
  programId?: string
  courseId?: string
}) {
  return (
    <Suspense fallback={null}>
      {kind === 'settings' ? <SettingsWindow /> : null}
      {kind === 'today' ? <TodayPanel programId={programId} /> : null}
      {kind === 'file' ? <PreviewWindow itemId={id} /> : null}
      {kind === 'canvas-file' ? (
        <FilePreviewWindow fileId={id} programId={programId} courseId={courseId} />
      ) : null}
    </Suspense>
  )
}
