import { z } from 'zod'
import { type CardSettings, preloadable } from '@/app/extensions'

export const NOTE_MAX_CHARS = 10_000

/** The note colors (M14 §4): palette tokens, shown as pale paper so text reads in both themes. */
export const NOTE_COLORS = [
  'subject-2',
  'subject-3',
  'subject-4',
  'subject-5',
  'subject-7',
  'subject-8',
  'subject-10',
  'subject-11',
] as const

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
