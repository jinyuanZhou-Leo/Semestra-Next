import { z } from 'zod'
import { type CardSettings, preloadable } from '@/app/extensions'

export const NOTE_MAX_CHARS = 10_000

/**
 * The paper colors of a note (M14 §4) and their hues. They are the note's own colors, not the
 * course palette: the ids are what the first version stored (it took palette slots), kept so
 * stored notes and backups still read, but each now names a fixed paper hue (`paper.ts`).
 */
export const NOTE_HUES = {
  'subject-2': 50,
  'subject-3': 88,
  'subject-4': 128,
  'subject-5': 168,
  'subject-7': 215,
  'subject-8': 250,
  'subject-10': 305,
  'subject-11': 340,
} as const

export type NoteColor = keyof typeof NOTE_HUES

export const NOTE_COLORS = Object.keys(NOTE_HUES) as [NoteColor, ...NoteColor[]]

export const stickySettingsSchema = z.object({
  content: z.string().max(NOTE_MAX_CHARS).default(''),
  color: z.enum(NOTE_COLORS).default('subject-3'),
})

export type StickySettings = z.infer<typeof stickySettingsSchema>

/** The card's settings (`CardContribution.settings`), loaded with the card. */
export default {
  schema: stickySettingsSchema,
  component: preloadable(() => import('./StickySettingsForm')),
} satisfies CardSettings
