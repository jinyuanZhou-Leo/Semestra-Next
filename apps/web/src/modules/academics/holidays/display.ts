import { inkColor } from '@/lib/subject-color'
import { m } from '@/paraglide/messages'
import type { HolidayId } from './holidays'

/** How long the first-open animation (`HolidayMoment`, `scenes/`) lasts. */
export const SCENE_SECONDS = 7

/** Slots of the subject palette, so the colors follow the theme. */
type Colors = readonly [number, number, number]

const RED_GOLD: Colors = [1, 2, 1]
const NIGHT_SKY: Colors = [8, 10, 2]
const FIR_BERRY: Colors = [5, 1, 5]
const TERM: Colors = [8, 6, 9]

/** Each holiday's greeting and the colors that run through it. */
const HOLIDAYS: Record<HolidayId, { colors: Colors; greeting: () => string }> = {
  new_year: { colors: NIGHT_SKY, greeting: m.academics_holiday_new_year },
  new_year_eve: { colors: NIGHT_SKY, greeting: m.academics_holiday_new_year_eve },
  spring_eve: { colors: RED_GOLD, greeting: m.academics_holiday_spring_eve },
  spring: { colors: RED_GOLD, greeting: m.academics_holiday_spring },
  lantern: { colors: [2, 1, 9], greeting: m.academics_holiday_lantern },
  valentine: { colors: [1, 10, 11], greeting: m.academics_holiday_valentine },
  mid_autumn: { colors: [2, 3, 9], greeting: m.academics_holiday_mid_autumn },
  thanksgiving: { colors: [1, 2, 3], greeting: m.academics_holiday_thanksgiving },
  halloween: { colors: [2, 9, 2], greeting: m.academics_holiday_halloween },
  christmas_eve: { colors: FIR_BERRY, greeting: m.academics_holiday_christmas_eve },
  christmas: { colors: FIR_BERRY, greeting: m.academics_holiday_christmas },
  term_start: { colors: TERM, greeting: m.academics_holiday_term_start },
  term_end: { colors: TERM, greeting: m.academics_holiday_term_end },
}

/** The greeting and its gradient; it ends in the color it starts with, so it can run in a loop. */
export function holidayDisplay(id: HolidayId): { gradient: string; text: string } {
  const { colors, greeting } = HOLIDAYS[id]
  const inks = [...colors, colors[0]].map((n) => inkColor(`var(--subject-${n})`))
  return { gradient: `linear-gradient(90deg in oklab, ${inks.join(', ')})`, text: greeting() }
}
