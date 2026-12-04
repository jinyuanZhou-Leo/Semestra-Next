import { SCENE_SECONDS } from './display'
import { motion } from 'motion/react'
import type { HolidayId } from './holidays'

/**
 * The few seconds of animation across the top of the content area the first time the app is opened
 * on a holiday (M02 §5.8). Nothing here takes clicks, and everything is gone by `SCENE_SECONDS`.
 * Colors are the subject palette's tokens, so they follow light and dark.
 */

// Fixed pseudo-random numbers so every run looks the same (and the samples are repeatable).
function rand(i: number, salt = 1) {
  const x = Math.sin(i * 12.9898 + salt * 78.233) * 43758.5453
  return x - Math.floor(x)
}

function LanternArt({ size }: { size: number }) {
  return (
    <svg width={size} height={size * 1.5} viewBox="0 0 40 60" aria-hidden>
      <rect x="13" y="2" width="14" height="5" rx="1.5" fill="var(--subject-3)" />
      <ellipse cx="20" cy="22" rx="17" ry="15" fill="var(--subject-1)" />
      <ellipse
        cx="20"
        cy="22"
        rx="8"
        ry="15"
        fill="none"
        stroke="var(--subject-3)"
        strokeOpacity="0.6"
        strokeWidth="1.4"
      />
      <path d="M20 7v30" stroke="var(--subject-3)" strokeOpacity="0.6" strokeWidth="1.4" />
      <rect x="14" y="36" width="12" height="4" rx="1.5" fill="var(--subject-3)" />
      <path
        d="M20 40v16M17 41l-1 13M23 41l1 13"
        stroke="var(--subject-1)"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  )
}

function Lanterns() {
  const items = [
    { x: '58%', string: 36, size: 40, delay: 0 },
    { x: '68%', string: 70, size: 54, delay: 0.15 },
    { x: '78%', string: 46, size: 42, delay: 0.3 },
  ]
  return items.map((it, i) => (
    <motion.div
      key={i}
      className="absolute top-0 flex flex-col items-center"
      style={{ left: it.x, originY: 0 }}
      initial={{ y: -220, rotate: 0 }}
      animate={{
        y: [-220, 0, 0, -220],
        rotate: [0, 9, -7, 5, -3, 2, 0],
      }}
      transition={{
        y: {
          duration: SCENE_SECONDS - 0.5,
          times: [0, 0.18, 0.85, 1],
          ease: 'easeInOut',
          delay: it.delay,
        },
        rotate: { duration: 4, delay: it.delay + 0.8, ease: 'easeInOut' },
      }}
    >
      <div className="w-px bg-[var(--subject-3)]" style={{ height: it.string }} />
      <LanternArt size={it.size} />
    </motion.div>
  ))
}

function Snow() {
  return Array.from({ length: 60 }, (_, i) => {
    const size = 3 + rand(i) * 5
    const drift = (rand(i, 3) - 0.5) * 60
    return (
      <motion.span
        key={i}
        className="absolute rounded-full bg-[var(--subject-7)]"
        style={{ left: `${rand(i, 2) * 100}%`, top: -10, width: size, height: size }}
        initial={{ y: 0, x: 0, opacity: 0 }}
        animate={{ y: 140 + rand(i, 4) * 120, x: drift, opacity: [0, 0.9, 0.9, 0] }}
        transition={{ duration: 3.4 + rand(i, 5) * 1.4, delay: rand(i, 6) * 1.6, ease: 'linear' }}
      />
    )
  })
}

const FIREWORK_TONES = [
  'var(--subject-1)',
  'var(--subject-3)',
  'var(--subject-8)',
  'var(--subject-10)',
]

function Fireworks() {
  const bursts = [
    { x: '62%', y: 70, delay: 0.2, tone: 0 },
    { x: '80%', y: 40, delay: 0.7, tone: 2 },
    { x: '92%', y: 95, delay: 1.2, tone: 1 },
    { x: '71%', y: 120, delay: 1.7, tone: 3 },
    { x: '86%', y: 60, delay: 2.4, tone: 0 },
    { x: '66%', y: 30, delay: 3, tone: 2 },
    { x: '78%', y: 100, delay: 3.5, tone: 1 },
  ]
  return bursts.map((b, bi) => (
    <div key={bi} className="absolute" style={{ left: b.x, top: b.y }}>
      <motion.span
        className="absolute size-1.5 rounded-full"
        style={{ backgroundColor: FIREWORK_TONES[b.tone] }}
        initial={{ y: 180, opacity: 0 }}
        animate={{ y: [180, 0], opacity: [0, 1, 0] }}
        transition={{ duration: 0.5, delay: b.delay, ease: 'easeOut' }}
      />
      {Array.from({ length: 28 }, (_, i) => {
        const a = (i / 28) * Math.PI * 2 + rand(i, bi) * 0.2
        const d = 26 + rand(i, bi + 7) * 46
        return (
          <motion.span
            key={i}
            className="absolute size-1.5 rounded-full"
            style={{ backgroundColor: FIREWORK_TONES[(b.tone + (i % 2)) % 4] }}
            initial={{ x: 0, y: 0, opacity: 0, scale: 1 }}
            animate={{
              x: Math.cos(a) * d,
              y: [0, Math.sin(a) * d, Math.sin(a) * d + 18],
              opacity: [0, 1, 0],
              scale: [1, 1, 0.4],
            }}
            transition={{ duration: 1.5, delay: b.delay + 0.48, ease: [0.1, 0.8, 0.3, 1] }}
          />
        )
      })}
    </div>
  ))
}

function Bat() {
  return (
    <motion.svg
      width="34"
      height="16"
      viewBox="0 0 34 16"
      aria-hidden
      animate={{ scaleY: [1, 0.35, 1] }}
      transition={{ duration: 0.28, repeat: 18 }}
    >
      <path
        d="M17 5c-1 0-1.6-1.6-1.6-1.6S15 5 14 5.6C11 3 7 2 2 3c2 1.6 3 3.6 2.6 6 2-1 4-1 5.4.6 1-1.3 3-1.3 3.6.4C14.6 12 16 13 17 14c1-1 2.4-2 3.4-4 .6-1.7 2.6-1.7 3.6-.4 1.4-1.6 3.4-1.6 5.4-.6C29 6.6 30 4.6 32 3c-5-1-9 0-12 2.6-1-.6-1.4-2.2-1.4-2.2S18 5 17 5Z"
        fill="var(--subject-12)"
      />
    </motion.svg>
  )
}

function Bats() {
  const bats = [
    { top: 60, delay: 0, scale: 1.8 },
    { top: 120, delay: 0.3, scale: 1.3 },
    { top: 24, delay: 0.55, scale: 1.1 },
    { top: 160, delay: 0.85, scale: 0.9 },
    { top: 80, delay: 1.1, scale: 0.8 },
    { top: 40, delay: 1.5, scale: 1.4 },
  ]
  return bats.map((b, i) => (
    <motion.div
      key={i}
      className="absolute left-0"
      style={{ top: b.top, scale: b.scale }}
      initial={{ x: '-10vw' }}
      animate={{ x: '90vw', y: [0, -24, 10, -16, 0] }}
      transition={{ duration: 4.6, delay: b.delay, ease: 'easeInOut' }}
    >
      <Bat />
    </motion.div>
  ))
}

function MoonRise() {
  return (
    <motion.div
      className="absolute right-[10%] top-6 size-28 rounded-full bg-[var(--subject-3)]"
      style={{ boxShadow: '0 0 60px 20px color-mix(in oklch, var(--subject-3) 45%, transparent)' }}
      initial={{ y: 160, opacity: 0 }}
      animate={{ y: [160, 0, 0, -10], opacity: [0, 0.55, 0.55, 0] }}
      transition={{ duration: SCENE_SECONDS, times: [0, 0.35, 0.78, 1], ease: 'easeOut' }}
    >
      <span className="absolute left-6 top-8 size-4 rounded-full bg-[var(--subject-2)] opacity-25" />
      <span className="absolute right-7 top-14 size-6 rounded-full bg-[var(--subject-2)] opacity-20" />
      <span className="absolute bottom-6 left-12 size-3 rounded-full bg-[var(--subject-2)] opacity-25" />
    </motion.div>
  )
}

function Hearts() {
  return Array.from({ length: 18 }, (_, i) => {
    const size = 12 + rand(i) * 14
    return (
      <motion.svg
        key={i}
        viewBox="0 0 24 24"
        width={size}
        height={size}
        aria-hidden
        className="absolute"
        style={{ left: `${55 + rand(i, 2) * 42}%`, top: 210 }}
        initial={{ y: 0, opacity: 0 }}
        animate={{
          y: -200 - rand(i, 3) * 40,
          x: [0, (rand(i, 4) - 0.5) * 40, 0],
          opacity: [0, 0.9, 0],
        }}
        transition={{ duration: 3.2 + rand(i, 5), delay: rand(i, 6) * 2.2, ease: 'easeOut' }}
      >
        <path
          d="M12 21s-8.5-4.9-8.5-11A4.7 4.7 0 0 1 12 7.3 4.7 4.7 0 0 1 20.5 10c0 6.1-8.5 11-8.5 11Z"
          fill={i % 3 ? 'var(--subject-10)' : 'var(--subject-11)'}
        />
      </motion.svg>
    )
  })
}

function Leaves() {
  return Array.from({ length: 16 }, (_, i) => (
    <motion.svg
      key={i}
      viewBox="0 0 24 24"
      width={18 + rand(i) * 12}
      aria-hidden
      className="absolute"
      style={{ left: `${rand(i, 2) * 100}%`, top: -30 }}
      initial={{ y: 0, rotate: 0, opacity: 0 }}
      animate={{
        y: 220 + rand(i, 3) * 60,
        x: [0, 30, -20, 10],
        rotate: [0, 120, 40, 200],
        opacity: [0, 1, 1, 0],
      }}
      transition={{ duration: 4 + rand(i, 4), delay: rand(i, 5) * 1.8, ease: 'easeInOut' }}
    >
      <path
        d="M12 22v-5.5l-5.6 1 .8-2.2-4.2-3.6 1.6-.7-1-3.2 3 .7.6-1.5 2.6 2.7-.9-5.6 1.9 1L12 1.8l1.2 2.3 1.9-1-.9 5.6 2.6-2.7.6 1.5 3-.7-1 3.2 1.6.7-4.2 3.6.8 2.2-5.6-1"
        fill={i % 2 ? 'var(--subject-2)' : 'var(--subject-1)'}
      />
    </motion.svg>
  ))
}

const FLIGHT = 'M-20 230 C 200 220, 320 60, 520 110 S 820 180, 1020 30'
const FLIGHT_SECONDS = 4.8

/** A paper plane loops across a fixed 1000×260 stage in the middle, leaving a dotted trail. */
function PaperPlane() {
  return (
    <div className="absolute top-0 left-1/2 h-[260px] w-[1000px] -translate-x-1/2">
      <svg className="absolute inset-0 overflow-visible" width="1000" height="260" aria-hidden>
        <motion.path
          d={FLIGHT}
          fill="none"
          stroke="var(--primary)"
          strokeOpacity="0.35"
          strokeWidth="2"
          strokeDasharray="6 10"
          initial={{ pathLength: 0, opacity: 1 }}
          animate={{ pathLength: 1, opacity: [1, 1, 0] }}
          transition={{
            pathLength: { duration: FLIGHT_SECONDS, ease: 'easeInOut' },
            opacity: { duration: SCENE_SECONDS - 0.5, times: [0, 0.85, 1] },
          }}
        />
      </svg>
      <motion.div
        className="absolute top-0 left-0 text-primary"
        style={{ offsetPath: `path("${FLIGHT}")` }}
        initial={{ offsetDistance: '0%' }}
        animate={{ offsetDistance: '100%' }}
        transition={{ duration: FLIGHT_SECONDS, ease: 'easeInOut' }}
      >
        <svg viewBox="0 0 24 24" width="30" height="30" aria-hidden style={{ rotate: '45deg' }}>
          <path
            d="M21.5 2.5 2.8 10.2l7 2.6 2.6 7Z"
            fill="var(--background)"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinejoin="round"
          />
          <path
            d="m21.5 2.5-11.7 10.3"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </svg>
      </motion.div>
    </div>
  )
}

const CONFETTI = [
  'var(--subject-1)',
  'var(--subject-3)',
  'var(--subject-4)',
  'var(--subject-7)',
  'var(--subject-9)',
  'var(--primary)',
]

/** Two waves of confetti from the bottom corners. */
function Confetti() {
  return Array.from({ length: 90 }, (_, i) => {
    const fromLeft = i % 2 === 0
    const wave = i % 3 === 0 ? 1.8 : 0
    const angle = (fromLeft ? -60 : -120) + (rand(i) - 0.5) * 50
    const speed = 180 + rand(i, 2) * 220
    const a = (angle * Math.PI) / 180
    return (
      <motion.span
        key={i}
        className="absolute h-2.5 w-1.5 rounded-[1px]"
        style={{
          left: fromLeft ? '4%' : '96%',
          top: 250,
          backgroundColor: CONFETTI[i % CONFETTI.length],
        }}
        initial={{ x: 0, y: 0, rotate: 0, opacity: 0 }}
        animate={{
          x: Math.cos(a) * speed,
          y: [0, Math.sin(a) * speed, Math.sin(a) * speed + 280],
          rotate: rand(i, 3) * 720,
          opacity: [1, 1, 0],
        }}
        transition={{ duration: 3.2, delay: wave + rand(i, 4) * 0.3, ease: [0.15, 0.7, 0.4, 1] }}
      />
    )
  })
}

export function HolidayScene({ id }: { id: HolidayId }) {
  switch (id) {
    case 'spring_eve':
    case 'spring':
    case 'lantern':
      return <Lanterns />
    case 'christmas_eve':
    case 'christmas':
      return <Snow />
    case 'new_year':
    case 'new_year_eve':
      return <Fireworks />
    case 'halloween':
      return <Bats />
    case 'mid_autumn':
      return <MoonRise />
    case 'valentine':
      return <Hearts />
    case 'thanksgiving':
      return <Leaves />
    case 'term_start':
      return <PaperPlane />
    case 'term_end':
      return <Confetti />
  }
}
