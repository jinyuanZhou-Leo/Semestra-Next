import { Suspense } from 'react'
import { preloadable } from '@/app/extensions'
import type { HolidayId } from './holidays'

const Glyph = preloadable(() => import('./glyphs'))

/**
 * A holiday's drawing (`glyphs.tsx`), loaded on demand: the shell and page headers that show it
 * load before any holiday is known. Until it arrives an empty box of the same size holds its place.
 */
export function HolidayGlyph(props: { id: HolidayId; play: number; className?: string }) {
  return (
    <Suspense fallback={<span aria-hidden className={`block ${props.className ?? ''}`} />}>
      <Glyph {...props} />
    </Suspense>
  )
}
