import { preloadableNamed } from '@/app/extensions'
import { desktopApp } from '@/lib/desktop'

/** What to show: a file, optionally a page in it and words to highlight (a search hit). */
export type PreviewTarget = { itemId: string; page?: number; terms?: readonly string[] }

/**
 * The file preview (M07 §6.1), the one way into it from anywhere: it is opened by a click, so its
 * code (Markdown, KaTeX, pdf.js, the find field) loads on demand. The place that opens it mounts it
 * the first time it is needed, inside its own `OnDemand`, and calls
 * `preload(PreviewDialog)` on hover or focus of what opens it (CLAUDE.md, click-only code). In the
 * desktop app opening it opens the file in a window of its own (M19 §6).
 */
export const PreviewDialog = preloadableNamed(
  () =>
    desktopApp() ? import('./components/PreviewOpener') : import('./components/PreviewDialog'),
  'PreviewDialog',
)
