import { preloadableNamed } from '../extensions'

/**
 * The card board of a board page (`PageContribution.board`), loaded with the page: `ScopePage`
 * renders it and `preloadPage` loads it before the page shows.
 */
export const Board = preloadableNamed(() => import('./Board'), 'Board')
