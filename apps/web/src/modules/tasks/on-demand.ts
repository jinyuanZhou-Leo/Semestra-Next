import { preload, preloadableNamed } from '@/app/extensions'

// Parts of the to-do UI that show only after a click, so their code loads on demand (CLAUDE.md,
// click-only code): what opens one preloads it on hover or focus, and the place that shows it
// mounts it the first time it is needed, inside its own `<Suspense fallback={null}>`.

/**
 * A card's new row (title, chips, date picker), opened by the card header's add button. The To-do
 * page shows the row at once and imports it as is.
 */
export const NewTaskRow = preloadableNamed(() => import('./components/NewTaskRow'), 'NewTaskRow')

/** A task's details, opened from its row (or a link to it, `?task=`). */
export const TaskDetail = preloadableNamed(() => import('./components/TaskDetail'), 'TaskDetail')

/** Naming a new list, or renaming one. */
export const ListDialog = preloadableNamed(() => import('./components/ListDialog'), 'ListDialog')

/** Starts loading the To-do page's dialogs. */
export function preloadTasksDialogs() {
  void preload(TaskDetail)
  void preload(ListDialog)
}
