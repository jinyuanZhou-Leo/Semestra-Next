/**
 * A request to show a page in a preview (a contents entry, a search hit, the page box). A new
 * object each time, so asking for the page already shown scrolls back to it. With `match`, the
 * view goes on to that marked match on the page (0 the first), into the middle of the view.
 */
export type PageTarget = { readonly page: number; readonly match?: number }

export function pageTarget(page: number, match?: number): PageTarget {
  return match === undefined ? { page } : { page, match }
}
