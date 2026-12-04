import { m } from '@/paraglide/messages'
import type { HolidayId } from './holidays'

/** Each holiday's color (a subject palette token, so it follows the theme) and greeting. */
export const HOLIDAY_DISPLAY: Record<HolidayId, { tone: string; greeting: () => string }> = {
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
