import { m } from '@/paraglide/messages'

/** A palette slot (`subject-1` … `subject-12`) or a user-chosen `#rrggbb` color (M00 §4.6). */
export type SubjectColorRef = `subject-${number}` | `#${string}`

export const SUBJECT_PALETTE_SIZE = 12

/** The palette slots in order. */
export const PALETTE = Array.from(
  { length: SUBJECT_PALETTE_SIZE },
  (_, i) => `subject-${i + 1}` as const,
)

const NAMES = [
  m.color_red,
  m.color_orange,
  m.color_yellow,
  m.color_lime,
  m.color_green,
  m.color_teal,
  m.color_cyan,
  m.color_blue,
  m.color_indigo,
  m.color_purple,
  m.color_pink,
  m.color_gray,
]

/** The name of a palette slot (`subject-3` → "Yellow"). */
export function paletteName(slot: string): string {
  const n = Number(/^subject-(\d+)$/.exec(slot)?.[1])
  return NAMES[n - 1]?.() ?? slot
}

const HEX = /^#[0-9a-f]{6}$/i

/**
 * CSS color for a course or subject. Palette slots are theme tokens with light and dark variants;
 * custom hex colors are used as given. Unknown values fall back to the first slot.
 */
export function subjectColor(ref: string | null | undefined): string {
  const slot = /^subject-(\d+)$/.exec(ref ?? '')
  if (slot) {
    const n = Number(slot[1])
    if (n >= 1 && n <= SUBJECT_PALETTE_SIZE) return `var(--subject-${n})`
  }
  if (ref && HEX.test(ref)) return ref
  return 'var(--subject-1)'
}

/**
 * A palette or custom color (as a CSS color) used as a foreground: an icon, a check, a stroke.
 * Fills and dots take the color as it is; on a foreground the light slots (yellow, lime, …) are
 * darkened to `--ink-lightness` so they keep 3:1 on the card in light mode, same hue and chroma.
 */
export function inkColor(color: string): string {
  return `oklch(from ${color} min(l, var(--ink-lightness)) c h)`
}
