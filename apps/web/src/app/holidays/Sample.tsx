import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useState } from 'react'
import { HolidayGlyph } from './glyphs'
import { SAMPLE_TEXT, SCENE, sampleConcept, sampleHoliday } from './sample-state'
import { HolidayScene, SCENE_SECONDS } from './scenes'

/** Concept A: the Program tile in the sidebar dresses up. */
export function SampleTile({ fallback }: { fallback: React.ReactNode }) {
  const id = sampleHoliday()
  const [play, setPlay] = useState(0)
  if (!id || !sampleConcept().includes('a')) return fallback
  return (
    <motion.div
      className="flex aspect-square size-8 items-center justify-center rounded-lg text-white"
      style={{ backgroundColor: SAMPLE_TEXT[id].tone, ['--tile' as string]: SAMPLE_TEXT[id].tone }}
      initial={{ rotateY: 90 }}
      animate={{ rotateY: 0 }}
      transition={{ duration: 0.5, ease: 'easeOut', delay: 0.3 }}
      onMouseEnter={() => setPlay((n) => n + 1)}
      title={SAMPLE_TEXT[id].greeting}
    >
      <HolidayGlyph id={id} play={play} className="size-5" />
    </motion.div>
  )
}

/** Concept B: the Today subtitle leads with the holiday. */
export function SampleSubtitle() {
  const id = sampleHoliday()
  const [play, setPlay] = useState(0)
  if (!id || !sampleConcept().includes('b')) return null
  const t = SAMPLE_TEXT[id]
  return (
    <span
      className="inline-flex items-center gap-1.5 font-medium"
      style={{ color: t.tone }}
      onMouseEnter={() => setPlay((n) => n + 1)}
    >
      <HolidayGlyph id={id} play={play} className="size-4" />
      {t.greeting}
    </span>
  )
}

/** Concept C: a few seconds of animation over the top of the page, once a day. */
export function SampleScene() {
  const gallery = <SampleGallery />
  const id = sampleHoliday()
  const [shown, setShown] = useState(true)
  useEffect(() => {
    const t = setTimeout(() => setShown(false), SCENE_SECONDS * 1000)
    return () => clearTimeout(t)
  }, [])
  if (!id || !sampleConcept().includes('c')) return gallery
  return (
    <AnimatePresence>
      {shown ? (
        <motion.div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 top-0 z-20 h-64 overflow-hidden"
          exit={{ opacity: 0 }}
          transition={{ duration: 0.4 }}
        >
          <HolidayScene id={id} />
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}

export { SCENE, SAMPLE_TEXT }

const ALL = Object.keys(SAMPLE_TEXT) as (keyof typeof SAMPLE_TEXT)[]

/** Samples: `?gallery=1` shows every tile big, replaying every few seconds. */
export function SampleGallery() {
  const [play, setPlay] = useState(0)
  useEffect(() => {
    const t = setInterval(() => setPlay((n) => n + 1), 3200)
    return () => clearInterval(t)
  }, [])
  if (!new URLSearchParams(location.search).get('gallery')) return null
  return (
    <div className="fixed inset-0 z-50 grid grid-cols-5 content-center gap-x-6 gap-y-10 bg-background p-16">
      {ALL.map((id) => (
        <div key={id} className="flex flex-col items-center gap-3">
          <div
            className="flex size-24 items-center justify-center rounded-3xl text-white"
            style={{ backgroundColor: SAMPLE_TEXT[id].tone, ['--tile' as string]: SAMPLE_TEXT[id].tone }}
          >
            <HolidayGlyph id={id} play={play} className="size-14" />
          </div>
          <div className="text-sm font-medium">{SAMPLE_TEXT[id].name}</div>
          <div className="text-xs text-muted-foreground">{SAMPLE_TEXT[id].greeting}</div>
        </div>
      ))}
    </div>
  )
}
