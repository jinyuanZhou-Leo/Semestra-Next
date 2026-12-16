import { preloadableNamed } from '@/app/extensions'

/**
 * A routine's dialog (M12 自动任务): its prompt editor and schedule. It opens only on a click (or
 * `?new`), so its code loads on demand (CLAUDE.md, click-only code): the routines page preloads
 * it as the pointer or focus comes to the list, and it is mounted once it opens, inside its own
 * `<Suspense fallback={null}>`.
 */
export const RoutineDialog = preloadableNamed(() => import('./RoutineDialog'), 'RoutineDialog')
