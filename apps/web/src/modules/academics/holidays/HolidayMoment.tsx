import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useState } from 'react'
import { useReducedMotion } from '@/app/theme'
import { useUiPref } from '@/app/ui-pref'
import { HolidayScene, SCENE_SECONDS } from './scenes'
import { useHoliday } from './use-holiday'

/** Lets the page under it render first, so the animation isn't spent on a loading screen. */
const START_DELAY_MS = 600

/**
 * The short animation over the top of the content area the first time the app is opened on a
 * holiday, once per Program and day (M02 §5.8). It never takes clicks; with reduced motion it
 * doesn't play. The parent must be `relative`.
 */
export function HolidayMoment({ programId }: { programId: string }) {
  const holiday = useHoliday(programId)
  const skip = useReducedMotion()
  const key = holiday ? `${holiday.date}:${holiday.id}` : ''
  const [seen, setSeen, loaded] = useUiPref('academics.holiday_seen', '', { scope: programId })
  const due = holiday !== null && !skip && loaded && seen !== key
  const [playing, setPlaying] = useState<string | null>(null)

  useEffect(() => {
    if (!due) return
    const start = setTimeout(() => {
      setPlaying(key)
      setSeen(key)
    }, START_DELAY_MS)
    return () => clearTimeout(start)
  }, [due, key, setSeen])

  useEffect(() => {
    if (!playing) return
    const stop = setTimeout(() => setPlaying(null), SCENE_SECONDS * 1000)
    return () => clearTimeout(stop)
  }, [playing])

  return (
    <AnimatePresence>
      {playing && holiday ? (
        <motion.div
          key={playing}
          aria-hidden
          className="pointer-events-none absolute inset-x-0 top-0 z-20 h-72 overflow-hidden"
          exit={{ opacity: 0 }}
          transition={{ duration: 0.4 }}
        >
          <HolidayScene id={holiday.id} />
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}
