import { MotionConfig, motion } from 'motion/react'
import type { ReactNode } from 'react'
import { useReducedMotion } from '@/app/theme'
import type { HolidayId } from './holidays'

/**
 * One small drawing per holiday, on the 24×24 grid and stroke style of the app's icons. Each part
 * that moves is its own element; `play` changes to replay the short animation (entrance, hover).
 */
const S = {
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.6,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const

function Lantern({ play }: { play: number }) {
  return (
    <motion.g
      key={play}
      style={{ originX: '12px', originY: '1px' }}
      initial={{ rotate: 0 }}
      animate={{ rotate: [0, -12, 9, -5, 2, 0] }}
      transition={{ duration: 2.2, ease: 'easeInOut' }}
    >
      <path {...S} d="M12 1.5v2.5" />
      <path {...S} d="M9 4h6v1.6H9z" />
      <ellipse {...S} cx="12" cy="11.4" rx="6.2" ry="5.8" />
      <ellipse {...S} cx="12" cy="11.4" rx="2.8" ry="5.8" />
      <path {...S} d="M9.5 17.2h5v1.5h-5z" />
      <motion.g
        style={{ originX: '12px', originY: '18.7px' }}
        animate={{ rotate: [0, 10, -8, 4, 0] }}
        transition={{ duration: 2.2, ease: 'easeInOut', delay: 0.15 }}
      >
        <path {...S} d="M12 18.7v4M10.6 19.5l-.4 3M13.4 19.5l.4 3" />
      </motion.g>
    </motion.g>
  )
}

function Tree({ play }: { play: number }) {
  const lights = [
    [10, 10.5],
    [14.2, 13.2],
    [9.2, 16.4],
    [13.4, 18.2],
  ]
  return (
    <g key={play}>
      <path {...S} d="M12 4.5 7 11h2.6L6 16h3l-3.2 4.4h12.4L15 16h3l-3.6-5H17z" />
      <path {...S} d="M12 20.4V23" />
      {lights.map(([x, y], i) => (
        <motion.circle
          key={i}
          cx={x}
          cy={y}
          r="0.9"
          fill="currentColor"
          initial={{ opacity: 0.25 }}
          animate={{ opacity: [0.25, 1, 0.45, 1] }}
          transition={{ duration: 1.6, delay: 0.25 + i * 0.18 }}
        />
      ))}
      <motion.path
        d="M12 .6l.9 1.9 2 .3-1.5 1.4.4 2-1.8-1-1.8 1 .4-2-1.5-1.4 2-.3z"
        fill="currentColor"
        style={{ originX: '12px', originY: '3px' }}
        initial={{ scale: 0, rotate: -90 }}
        animate={{ scale: [0, 1.35, 1], rotate: [-90, 15, 0] }}
        transition={{ duration: 0.9, delay: 0.1, ease: 'backOut' }}
      />
    </g>
  )
}

function Pumpkin({ play }: { play: number }) {
  return (
    <motion.g
      key={play}
      style={{ originX: '12px', originY: '21px' }}
      animate={{ rotate: [0, -8, 6, -3, 0], scaleY: [1, 0.92, 1.04, 1] }}
      transition={{ duration: 1.4, ease: 'easeInOut' }}
    >
      <path
        {...S}
        d="M12 7c-2-1.2-5-1.1-7 .6C3.4 9 2.6 11 2.6 13.4c0 4.2 3.6 7.1 9.4 7.1s9.4-2.9 9.4-7.1c0-2.4-.8-4.4-2.4-5.8-2-1.7-5-1.8-7-.6Z"
      />
      <path {...S} d="M7.6 7.6c-1 1.2-1.4 2.4-1.5 3.4M16.4 7.6c1 1.2 1.4 2.4 1.5 3.4" />
      <path {...S} d="M12 7c0-1.8.6-3.2 2-4.2" />
      <motion.g
        initial={{ opacity: 0 }}
        animate={{ opacity: [0, 1, 0.5, 1] }}
        transition={{ duration: 1.2, delay: 0.5 }}
      >
        <path d="M7.8 13l1.7-2.4 1.6 2.4zM12.9 13l1.6-2.4 1.7 2.4z" fill="currentColor" />
        <path {...S} strokeWidth={1.3} d="M8.2 15.6l1.3 1.2 1.2-1 1.3 1 1.3-1 1.2 1 1.3-1.2" />
      </motion.g>
    </motion.g>
  )
}

function Moon({ play }: { play: number }) {
  return (
    <g key={play}>
      <motion.circle
        cx="12"
        cy="11"
        r="7.5"
        fill="currentColor"
        initial={{ fillOpacity: 0.1 }}
        animate={{ fillOpacity: [0.1, 0.35, 0.22] }}
        transition={{ duration: 1.6 }}
        stroke="currentColor"
        strokeWidth={1.6}
      />
      <circle cx="9.6" cy="9" r="1.1" fill="currentColor" opacity="0.5" />
      <circle cx="14.2" cy="12.6" r="1.6" fill="currentColor" opacity="0.4" />
      <circle cx="10.6" cy="14.2" r="0.7" fill="currentColor" opacity="0.5" />
      <motion.path
        {...S}
        d="M2.5 20.5h6.2a2.1 2.1 0 0 0 0-4.2 3 3 0 0 0-5.6 1 1.6 1.6 0 0 0-.6 3.2Z"
        fill="var(--tile, var(--background))"
        initial={{ x: -10, opacity: 0 }}
        animate={{ x: [-10, 2, 0], opacity: 1 }}
        transition={{ duration: 1.8, ease: 'easeOut' }}
      />
    </g>
  )
}

function Heart({ play }: { play: number }) {
  return (
    <motion.path
      key={play}
      {...S}
      fill="currentColor"
      fillOpacity={0.25}
      d="M12 20.5s-8-4.6-8-10.4A4.4 4.4 0 0 1 12 7.6a4.4 4.4 0 0 1 8 2.5c0 5.8-8 10.4-8 10.4Z"
      style={{ originX: '12px', originY: '14px' }}
      animate={{ scale: [1, 1.22, 1, 1.14, 1] }}
      transition={{ duration: 1.1, times: [0, 0.2, 0.4, 0.6, 1] }}
    />
  )
}

function Fireworks({ play }: { play: number }) {
  const rays = Array.from({ length: 8 }, (_, i) => (i / 8) * Math.PI * 2)
  return (
    <g key={play}>
      {rays.map((a, i) => (
        <motion.line
          key={i}
          {...S}
          x1={12 + Math.cos(a) * 3}
          y1={11 + Math.sin(a) * 3}
          x2={12 + Math.cos(a) * 7.5}
          y2={11 + Math.sin(a) * 7.5}
          initial={{ pathLength: 0, opacity: 0 }}
          animate={{ pathLength: [0, 1, 1], opacity: [0, 1, 0.85] }}
          transition={{ duration: 0.8, delay: 0.35, ease: 'easeOut' }}
        />
      ))}
      <motion.circle
        cx="12"
        cy="11"
        r="1.3"
        fill="currentColor"
        initial={{ cy: 23, opacity: 1 }}
        animate={{ cy: 11 }}
        transition={{ duration: 0.4, ease: 'easeOut' }}
      />
    </g>
  )
}

function MapleLeaf({ play }: { play: number }) {
  return (
    <motion.path
      key={play}
      {...S}
      d="M12 22v-5.5M12 16.5l-5.6 1 .8-2.2-4.2-3.6 1.6-.7-1-3.2 3 .7.6-1.5 2.6 2.7-.9-5.6 1.9 1L12 1.8l1.2 2.3 1.9-1-.9 5.6 2.6-2.7.6 1.5 3-.7-1 3.2 1.6.7-4.2 3.6.8 2.2Z"
      style={{ originX: '12px', originY: '12px' }}
      initial={{ y: -8, rotate: -25, opacity: 0 }}
      animate={{ y: 0, rotate: [-25, 12, -6, 0], opacity: 1 }}
      transition={{ duration: 1.6, ease: 'easeOut' }}
    />
  )
}

function PaperPlane({ play }: { play: number }) {
  return (
    <g key={play}>
      <motion.path
        {...S}
        strokeDasharray="1.2 2.2"
        d="M2 21c3-1 4.5-3 6-5.5"
        initial={{ pathLength: 0 }}
        animate={{ pathLength: 1 }}
        transition={{ duration: 0.8, delay: 0.5 }}
      />
      <motion.g
        initial={{ x: -10, y: 10, opacity: 0 }}
        animate={{ x: 0, y: 0, opacity: 1 }}
        transition={{ duration: 0.9, ease: 'easeOut' }}
      >
        <path {...S} d="M21.5 2.5 2.8 10.2l7 2.6 2.6 7Z" />
        <path {...S} d="m21.5 2.5-11.7 10.3" />
      </motion.g>
    </g>
  )
}

function CapToss({ play }: { play: number }) {
  return (
    <motion.g
      key={play}
      style={{ originX: '12px', originY: '11px' }}
      animate={{ y: [0, -7, 0], rotate: [0, -200, -360] }}
      transition={{ duration: 1.1, ease: 'easeInOut' }}
    >
      <path
        {...S}
        d="M21.4 10.4a1 1 0 0 0 0-1.8L12.8 4.7a2 2 0 0 0-1.6 0L2.6 8.6a1 1 0 0 0 0 1.8l8.6 3.9a2 2 0 0 0 1.6 0Z"
      />
      <path {...S} d="M22 9.5v6M6 12.5V16c0 1.7 2.7 3 6 3s6-1.3 6-3v-3.5" />
    </motion.g>
  )
}

const GLYPHS: Record<HolidayId, (props: { play: number }) => ReactNode> = {
  new_year: Fireworks,
  spring_eve: Lantern,
  spring: Lantern,
  lantern: Lantern,
  valentine: Heart,
  mid_autumn: Moon,
  thanksgiving: MapleLeaf,
  halloween: Pumpkin,
  christmas_eve: Tree,
  christmas: Tree,
  new_year_eve: Fireworks,
  term_start: PaperPlane,
  term_end: CapToss,
}

/**
 * The drawing of a holiday in `currentColor`. Changing `play` replays its animation; with reduced
 * motion it is drawn still. Parts drawn in the color behind it read `--tile` (default the page).
 */
export default function HolidayGlyph({
  id,
  play,
  className,
}: {
  id: HolidayId
  play: number
  className?: string
}) {
  const still = useReducedMotion()
  const Glyph = GLYPHS[id]
  return (
    <MotionConfig reducedMotion={still ? 'always' : 'never'}>
      <svg viewBox="0 0 24 24" aria-hidden className={className} overflow="visible">
        <Glyph play={play} />
      </svg>
    </MotionConfig>
  )
}
