import { NOTE_HUES, type NoteColor } from './schema'

/**
 * The paper of a note: light (dark in dark mode) with a little of its hue, so it reads as that
 * color rather than a gray. Lightness and chroma are theme tokens (`--note-*`).
 */
export function noteColor(color: NoteColor): string {
  return `oklch(var(--note-lightness) var(--note-chroma) ${NOTE_HUES[color]})`
}

/** The same hue at full strength: the ring around the chosen paper in the picker. */
export function noteRing(color: NoteColor): string {
  return `oklch(var(--note-ring-lightness) 0.13 ${NOTE_HUES[color]})`
}
