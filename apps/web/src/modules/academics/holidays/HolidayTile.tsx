import { GraduationCap } from 'lucide-react'
import { motion } from 'motion/react'
import { type CSSProperties, useState } from 'react'
import { HOLIDAY_DISPLAY } from './display'
import { HolidayGlyph } from './HolidayGlyph'
import type { Holiday } from './use-holiday'

const TILE = 'flex aspect-square size-8 items-center justify-center rounded-lg'

/**
 * The square at the top of the sidebar (M02 §5.8): the graduation cap, or on a holiday that day's
 * drawing in its color, turning in once. Pointing at it plays the drawing's animation again.
 */
export function HolidayTile({ holiday }: { holiday: Holiday | null }) {
  const [play, setPlay] = useState(0)
  if (!holiday) {
    return (
      <div className={`${TILE} bg-sidebar-primary text-sidebar-primary-foreground`}>
        <GraduationCap aria-hidden className="size-4" />
      </div>
    )
  }
  const tone = HOLIDAY_DISPLAY[holiday.id].tone
  return (
    <motion.div
      key={holiday.id}
      className={`${TILE} text-white`}
      style={{ backgroundColor: tone, '--tile': tone } as CSSProperties}
      initial={{ rotateY: 90 }}
      animate={{ rotateY: 0 }}
      transition={{ duration: 0.5, ease: 'easeOut', delay: 0.3 }}
      onPointerEnter={() => setPlay((n) => n + 1)}
    >
      <HolidayGlyph id={holiday.id} play={play} className="size-5" />
    </motion.div>
  )
}
