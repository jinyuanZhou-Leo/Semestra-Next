import type { HolidayId } from '../holidays'
import { fireworks } from './fireworks'
import { hearts } from './hearts'
import { skyLanterns, spring } from './lanterns'
import { maple } from './maple'
import { halloween, midAutumn } from './moon'
import type { Scene } from './stage'
import { firstDay, lastDay } from './term'
import { winter } from './winter'

export const SCENES: Record<HolidayId, Scene> = {
  new_year: fireworks,
  new_year_eve: fireworks,
  spring_eve: spring,
  spring,
  lantern: skyLanterns,
  valentine: hearts,
  mid_autumn: midAutumn,
  thanksgiving: maple,
  halloween,
  christmas_eve: winter,
  christmas: winter,
  term_start: firstDay,
  term_end: lastDay,
}
