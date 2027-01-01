import { preload, preloadableNamed } from '@/app/extensions'
import { PreviewDialog } from './preview'

// The files page's dialogs open only on a click (or a link: `?file=`, `?organize=true`), so their
// code loads on demand (CLAUDE.md, click-only code): the page preloads them as the pointer or focus
// comes to it, and each is mounted while it is open, inside its own `OnDemand`.
// The preview, which other modules open too, is in `preview.ts`.

/** Rename, move, delete, new folder and new link. */
export const ItemDialogs = preloadableNamed(() => import('./components/ItemDialogs'), 'ItemDialogs')

/** Organizing the course's files (M07 §8). */
export const OrganizeDialog = preloadableNamed(
  () => import('./components/OrganizeDialog'),
  'OrganizeDialog',
)

/**
 * The files being uploaded, which `UploadsHost` shows on any page. A files page brings its code
 * (`useStartUploads`), so it is there before anything can be uploaded.
 */
export const UploadsPanel = preloadableNamed(
  () => import('./components/UploadsPanel'),
  'UploadsPanel',
)

/** Starts loading the files page's dialogs and the preview. */
export function preloadFilesDialogs() {
  for (const dialog of [PreviewDialog, ItemDialogs, OrganizeDialog]) void preload(dialog)
}
