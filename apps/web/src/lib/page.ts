/**
 * The shared layout of a page's body, as class names (M02 §5.1), so pages from different modules
 * and plugins read alike without depending on each other.
 */

/**
 * The row under the page header: views and search on the left, then the page's buttons on the
 * right (`ml-auto`), at most one of them primary. Its controls are `size="sm"` (32px).
 */
export const PAGE_TOOLBAR = 'flex min-h-8 flex-wrap items-center gap-2'

/** The search field in a page toolbar, as tall as the toolbar's buttons. */
export const PAGE_SEARCH = 'h-8 w-64'

/** A column beside the page's content for navigation or filters (lists, calendars to show). */
export const PAGE_SIDE = 'w-56 shrink-0'

/** A heading inside the page's content (the selected list, the week shown, a section). */
export const PAGE_HEADING = 'font-heading text-base font-medium'
