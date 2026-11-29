/**
 * Color choices of the plugins' cards (M14 §0): `primary` (the accent), a palette slot
 * (`subject-1` … `subject-12`) or a custom `#rrggbb`, picked with `components/ColorPicker`.
 * `colorVar` turns one into a CSS color; tokens follow light/dark mode and the accent.
 */
export const PLUGIN_COLOR = /^(primary|subject-(1[0-2]|[1-9])|#[0-9a-fA-F]{6})$/

/** A choice of the first version (a green that is the palette's green now). */
const RENAMED: Record<string, string> = { success: 'subject-5' }

/** A stored color as a current choice (older cards may have `success`). */
export function pluginColor(color: string, fallback: string): string {
  const current = RENAMED[color] ?? color
  return PLUGIN_COLOR.test(current) ? current : fallback
}

/** Any color a plugin stores: a token becomes its theme variable, a hex is used as it is. */
export function colorVar(color: string): string {
  const current = pluginColor(color, 'primary')
  return current.startsWith('#') ? current : `var(--${current})`
}

/** A soft background of the same color that stays readable in both themes. */
export function colorTint(color: string, percent = 14): string {
  return `color-mix(in oklab, ${colorVar(color)} ${percent}%, var(--card))`
}

/** The note colors keep the hues they always had, whatever the palette's slots become. */
const NOTE_HUES: Record<string, number> = {
  'subject-2': 50,
  'subject-3': 88,
  'subject-4': 128,
  'subject-5': 168,
  'subject-7': 215,
  'subject-8': 250,
  'subject-10': 305,
  'subject-11': 340,
}

/**
 * The paper of a sticky note: light (dark in dark mode) with a little of the color, so it reads
 * as that color rather than a gray. Lightness and chroma are theme tokens.
 */
export function noteColor(color: string): string {
  const hue = NOTE_HUES[color]
  return hue === undefined
    ? `oklch(from ${colorVar(color)} var(--note-lightness) var(--note-chroma) h)`
    : `oklch(var(--note-lightness) var(--note-chroma) ${hue})`
}
