import { preload, preloadableNamed } from '@/app/extensions'

// The gradebook's dialogs open only on a click, so their code (the date picker, the form) loads
// on demand (CLAUDE.md, click-only code): the gradebook preloads them as the pointer or focus
// comes to it, and each is mounted the first time it opens, inside its own
// `<Suspense fallback={null}>`.

export const AssessmentDialog = preloadableNamed(
  () => import('./components/AssessmentDialog'),
  'AssessmentDialog',
)

export const BatchDialogs = preloadableNamed(
  () => import('./components/BatchDialogs'),
  'BatchDialogs',
)

export const OfficialGradeDialog = preloadableNamed(
  () => import('./components/OfficialGradeDialog'),
  'OfficialGradeDialog',
)

/** Starts loading the gradebook's dialogs. */
export function preloadGradebookDialogs() {
  void preload(AssessmentDialog)
  void preload(BatchDialogs)
  void preload(OfficialGradeDialog)
}
