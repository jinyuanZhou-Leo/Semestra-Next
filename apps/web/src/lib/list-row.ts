/**
 * A bordered list of rows split by separators (routines, search results, settings), as class
 * names so every such list looks alike. Not for loose cards: a lone `Item` keeps its own corners.
 *
 * The frame clips its rows to its corners, so the first and last row take the frame's rounding
 * and a row's tint runs edge to edge, level with the separators. Rows are `Item`s with
 * `LIST_ROW`, which squares the `Item`'s own corners. Pop-ups opened from a row are portalled and
 * are not clipped; focus rings of controls inside a row sit within the row's padding.
 */
export const LIST_FRAME =
  'gap-0 overflow-hidden rounded-2xl border has-data-[size=sm]:gap-0 has-data-[size=xs]:gap-0'

/** The separator between two rows of a `LIST_FRAME`: flush, no margin. */
export const LIST_SEPARATOR = 'my-0'

/**
 * A row that does nothing on its own, e.g. one holding a switch or a menu.
 */
export const LIST_ROW_BASE = 'relative rounded-none'

/**
 * A row that is clickable as a whole (an `Item` rendered as a button, or one with a stretched
 * `LIST_ROW_LINK`): tinted on hover, and on keyboard focus instead of a ring that would be cut
 * off by the frame.
 */
export const LIST_ROW =
  'relative rounded-none hover:bg-muted/50 focus-visible:border-transparent focus-visible:bg-muted/50 focus-visible:ring-0 has-[.list-row-link:focus-visible]:bg-muted/50'

/**
 * The button inside a `LIST_ROW` that opens it, stretched over the whole row so that controls
 * beside it (a switch, a menu) sit above it with `relative z-10`. Its focus shows as the row's tint.
 */
export const LIST_ROW_LINK =
  'list-row-link truncate text-left outline-none after:absolute after:inset-0'
