import { preloadableNamed } from '@/app/extensions'

// The desktop pages of the Program, term and course routes. Phones never render them (they have
// their own shell, M17), so the routes only import them on demand, and the Program route loads
// them on desktop: a phone does not download the desktop shell with the routes' code.
export const ProgramView = preloadableNamed(() => import('./shell/ScopeView'), 'ProgramView')
export const TermView = preloadableNamed(() => import('./shell/ScopeView'), 'TermView')
export const CourseView = preloadableNamed(() => import('./shell/ScopeView'), 'CourseView')
