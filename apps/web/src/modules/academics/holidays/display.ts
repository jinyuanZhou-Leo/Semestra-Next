import { inkColor } from '@/lib/subject-color'
import { m } from '@/paraglide/messages'
import type { HolidayId } from './holidays'

/** The Program tile's box (`HolidayTile`), the same with or without a holiday. */
export const TILE = 'flex aspect-square size-8 items-center justify-center rounded-lg'

/** How long the first-open animation (`HolidayMoment`, `scenes.tsx`) lasts. */
export const SCENE_SECONDS = 6.5

/** Each holiday's color (a subject palette token, so it follows the theme) and greeting. */
const HOLIDAYS: Record<HolidayId, { tone: string; greeting: () => string }> = {
  new_year: { tone: 'var(--subject-8)', greeting: m.academics_holiday_new_year },
  new_year_eve: { tone: 'var(--subject-8)', greeting: m.academics_holiday_new_year_eve },
  spring_eve: { tone: 'var(--subject-1)', greeting: m.academics_holiday_spring_eve },
  spring: { tone: 'var(--subject-1)', greeting: m.academics_holiday_spring },
  lantern: { tone: 'var(--subject-1)', greeting: m.academics_holiday_lantern },
  valentine: { tone: 'var(--subject-10)', greeting: m.academics_holiday_valentine },
  mid_autumn: { tone: 'var(--subject-2)', greeting: m.academics_holiday_mid_autumn },
  thanksgiving: { tone: 'var(--subject-2)', greeting: m.academics_holiday_thanksgiving },
  halloween: { tone: 'var(--subject-2)', greeting: m.academics_holiday_halloween },
  christmas_eve: { tone: 'var(--subject-5)', greeting: m.academics_holiday_christmas_eve },
  christmas: { tone: 'var(--subject-5)', greeting: m.academics_holiday_christmas },
  term_start: { tone: 'var(--primary)', greeting: m.academics_holiday_term_start },
  term_end: { tone: 'var(--primary)', greeting: m.academics_holiday_term_end },
}

export type HolidayDisplay = {
  /** The color as a foreground (drawing, greeting): light slots darkened so they read. */
  ink: string
  /** A soft background of the same color on the sidebar, for the Program tile. */
  tint: string
  greeting: () => string
}

export const HOLIDAY_DISPLAY = Object.fromEntries(
  Object.entries(HOLIDAYS).map(([id, { tone, greeting }]) => [
    id,
    {
      ink: inkColor(tone),
      tint: `color-mix(in oklab, ${tone} 18%, var(--sidebar))`,
      greeting,
    },
  ]),
) as Record<HolidayId, HolidayDisplay>
