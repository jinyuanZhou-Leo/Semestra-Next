import { inkColor } from '@/lib/subject-color'

/**
 * Color choices of the plugins' cards (M14 §0): `primary` (the accent), a palette slot
 * (`subject-1` … `subject-12`) or a custom `#rrggbb`, picked with `components/ColorPicker`.
 * `colorVar` turns one into a CSS color; tokens follow light/dark mode and the accent.
 */
export const PLUGIN_COLOR = /^(primary|subject-(1[0-2]|[1-9])|#[0-9a-fA-F]{6})$/

/**
 * What a card may store: a current choice, or `success`, a choice of the first version that
 * older cards and backups still hold (shown as the palette's green). Card schemas validate with
 * this, so the backend rejects anything else (M10).
 */
export const STORED_PLUGIN_COLOR = /^(primary|success|subject-(1[0-2]|[1-9])|#[0-9a-fA-F]{6})$/

const RENAMED: Record<string, string> = { success: 'subject-5' }

/** A stored color as a current choice (`success` becomes the palette's green). */
export function pluginColor(color: string, fallback: string): string {
  const current = RENAMED[color] ?? color
  return PLUGIN_COLOR.test(current) ? current : fallback
}

/** Any color a plugin stores: a token becomes its theme variable, a hex is used as it is. */
export function colorVar(color: string): string {
  const current = pluginColor(color, 'primary')
  return current.startsWith('#') ? current : `var(--${current})`
}

/** The color as an icon, check or stroke: light colors darkened so they read (`inkColor`). */
export function colorInk(color: string): string {
  return inkColor(colorVar(color))
}

/** A soft background of the same color that stays readable in both themes. */
export function colorTint(color: string, percent = 14): string {
  return `color-mix(in oklab, ${colorVar(color)} ${percent}%, var(--card))`
}
