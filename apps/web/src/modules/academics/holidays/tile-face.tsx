import { MotionConfig, motion } from 'motion/react'
import type { CSSProperties } from 'react'
import { useReducedMotion } from '@/app/theme'
import { TILE } from './display'
import { HolidayGlyph } from './HolidayGlyph'
import type { HolidayId } from './holidays'

/** The Program tile's holiday face (`HolidayTile`): turns in once, still with reduced motion. */
export default function TileFace(props: {
  id: HolidayId
  play: number
  style: CSSProperties
  onPointerEnter: () => void
}) {
  const still = useReducedMotion()
  return (
    <MotionConfig reducedMotion={still ? 'always' : 'never'}>
      <motion.div
        className={TILE}
        style={props.style}
        initial={{ rotateY: 90 }}
        animate={{ rotateY: 0 }}
        transition={{ duration: 0.5, ease: 'easeOut', delay: 0.3 }}
        onPointerEnter={props.onPointerEnter}
      >
        <HolidayGlyph id={props.id} play={props.play} className="size-5" />
      </motion.div>
    </MotionConfig>
  )
}
