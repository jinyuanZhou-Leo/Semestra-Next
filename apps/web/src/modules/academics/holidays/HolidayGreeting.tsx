import { useState } from 'react'
import { HOLIDAY_DISPLAY } from './display'
import { HolidayGlyph } from './HolidayGlyph'
import type { Holiday } from './use-holiday'

/** The holiday's drawing and greeting in its color, in a line of text (M02 §5.8). */
export function HolidayGreeting({ holiday }: { holiday: Holiday }) {
  const [play, setPlay] = useState(0)
  const { tone, greeting } = HOLIDAY_DISPLAY[holiday.id]
  return (
    <span
      className="inline-flex items-center gap-1.5 align-bottom font-medium"
      style={{ color: tone }}
      onPointerEnter={() => setPlay((n) => n + 1)}
    >
      <HolidayGlyph id={holiday.id} play={play} className="size-4 shrink-0" />
      {greeting()}
    </span>
  )
}
