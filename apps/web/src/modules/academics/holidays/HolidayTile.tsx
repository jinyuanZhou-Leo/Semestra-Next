import { GraduationCap } from 'lucide-react'
import { type CSSProperties, Suspense, useState } from 'react'
import { preloadable } from '@/app/extensions'
import { HOLIDAY_DISPLAY, TILE } from './display'
import type { Holiday } from './use-holiday'

/** The holiday face turns in with motion, which loads only when there is a holiday. */
const Face = preloadable(() => import('./tile-face'))

/**
 * The square at the top of the sidebar (M02 §5.8): the graduation cap, or on a holiday that day's
 * drawing in its color on a tint of it, turning in once. Pointing at it plays the drawing again.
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
  const { ink, tint } = HOLIDAY_DISPLAY[holiday.id]
  const style = { backgroundColor: tint, color: ink, '--tile': tint } as CSSProperties
  return (
    <Suspense fallback={<div className={TILE} style={style} />}>
      <Face
        key={holiday.id}
        id={holiday.id}
        play={play}
        style={style}
        onPointerEnter={() => setPlay((n) => n + 1)}
      />
    </Suspense>
  )
}
