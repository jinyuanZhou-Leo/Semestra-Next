import type { CardSize } from '../extensions'

/**
 * The shared look of card content (M10 §5.2), as class names: every list in a card uses the same
 * row and the same trailing detail, and every progress ring has the same size at the same card
 * size, so cards side by side line up and read the same way.
 */

/**
 * A list in a card. It reaches into the card's padding so its rows' hover and highlight do too,
 * while the rows' own `px-2` keeps their text on the card's content edge.
 */
export const CARD_LIST = '-mx-2 flex min-h-0 flex-1 scroll-fade flex-col overflow-y-auto'

/** One row of a `CARD_LIST`: 32px high, no dividers. Rows of two lines keep the padding and hover. */
export const CARD_ROW =
  'flex h-8 w-full min-w-0 shrink-0 items-center gap-2 rounded-lg px-2 py-0 text-left text-sm transition-colors hover:bg-muted/50'

/** The hover and corners of a card row, for rows that set their own height (two lines, tables). */
export const CARD_ROW_HOVER = 'rounded-lg transition-colors hover:bg-muted/50'

/** A row's trailing detail (a date, a count): small, muted, never wrapping. */
export const CARD_META =
  'ml-auto shrink-0 text-xs whitespace-nowrap text-muted-foreground tabular-nums'

/** A course's color dot at the start of a row; only where rows come from several courses. */
export const CARD_DOT = 'size-2 shrink-0 rounded-full'

/** A progress ring's diameter at each card size; pass `CARD_RING_STROKE` as its stroke. */
export const CARD_RING: Record<CardSize, string> = {
  s: 'size-20',
  m: 'size-24',
  l: 'size-32',
  xl: 'size-32',
}
export const CARD_RING_STROKE = 8

/** A card's headline number or time (a grade, a count, the next class's start). */
export const CARD_VALUE = 'font-heading text-3xl leading-tight font-semibold tabular-nums'

/** A card's label above its headline (on a small card, the card's name). */
export const CARD_LABEL = 'truncate text-xs text-muted-foreground'
