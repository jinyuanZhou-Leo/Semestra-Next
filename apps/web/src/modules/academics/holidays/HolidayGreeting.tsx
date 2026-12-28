import { holidayDisplay } from './display'
import type { HolidayId } from './holidays'

/**
 * The holiday's greeting with its colors running through the letters: twice when it appears and
 * again while pointed at; still with reduced motion (`.holiday-greeting` in `theme.css`, M02 §5.8).
 */
export function HolidayGreeting({ id }: { id: HolidayId }) {
  const { gradient, text } = holidayDisplay(id)
  return (
    <span className="holiday-greeting font-medium" style={{ backgroundImage: gradient }}>
      {text}
    </span>
  )
}
