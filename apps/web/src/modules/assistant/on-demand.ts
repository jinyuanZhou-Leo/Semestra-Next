import { preloadableNamed } from '@/app/extensions'

/**
 * Sem's parts that only a click shows (CLAUDE.md, click-only code): their code loads on demand,
 * the control that opens them preloads them as the pointer or focus comes to it, and each is
 * mounted once it opens, inside its own `<Suspense fallback={null}>`.
 */

/** The fields of a proposal (M12), from its Edit button. */
export const EditForm = preloadableNamed(() => import('./components/EditForm'), 'EditForm')

/**
 * A routine's dialog (M12 自动任务): its prompt editor and schedule, from the routines list or
 * `?new` (the route's loader preloads it then).
 */
export const RoutineDialog = preloadableNamed(
  () => import('./routines/RoutineDialog'),
  'RoutineDialog',
)
