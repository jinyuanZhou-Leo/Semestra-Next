import { AnimatePresence, motion } from 'motion/react'
import type { HolidayId } from './holidays'
import { HolidayScene } from './scenes'

/** The animation layer of `HolidayMoment`, loaded only when it is about to play. */
export default function MomentLayer({ playing, id }: { playing: string | null; id: HolidayId }) {
  return (
    <AnimatePresence>
      {playing ? (
        <motion.div
          key={playing}
          aria-hidden
          className="pointer-events-none absolute inset-x-0 top-0 z-20 h-72 overflow-hidden"
          exit={{ opacity: 0 }}
          transition={{ duration: 0.4 }}
        >
          <HolidayScene id={id} />
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}
