import { preload, preloadableNamed } from '@/app/extensions'

// The calendar's and the course schedule's dialogs open only on a click or a drag, so their code
// (forms, the date picker, the export renderer) loads on demand (CLAUDE.md, click-only code): the
// page preloads them as the pointer or focus comes to it, and each is mounted while it is open,
// inside its own `<Suspense fallback={null}>`.

export const EventDialog = preloadableNamed(() => import('./components/EventDialog'), 'EventDialog')

export const MeetingDialog = preloadableNamed(
  () => import('./components/MeetingDialog'),
  'MeetingDialog',
)

export const MoveDialog = preloadableNamed(() => import('./components/MoveDialog'), 'MoveDialog')

export const DragChoiceDialog = preloadableNamed(
  () => import('./components/DragChoiceDialog'),
  'DragChoiceDialog',
)

/** Export and subscribe (M04 §5.4). */
export const ShareDialog = preloadableNamed(
  () => import('./components/ExportDialog'),
  'ShareDialog',
)

export const SectionDialog = preloadableNamed(
  () => import('./components/SectionDialog'),
  'SectionDialog',
)

export const ExceptionDialog = preloadableNamed(
  () => import('./components/ExceptionDialog'),
  'ExceptionDialog',
)

/** Starts loading the dialogs of the term's calendar. */
export function preloadCalendarDialogs() {
  for (const dialog of [EventDialog, MeetingDialog, MoveDialog, DragChoiceDialog, ShareDialog]) {
    void preload(dialog)
  }
}

/** Starts loading the dialogs of a course's schedule. */
export function preloadCourseScheduleDialogs() {
  for (const dialog of [EventDialog, MeetingDialog, SectionDialog, ExceptionDialog]) {
    void preload(dialog)
  }
}
