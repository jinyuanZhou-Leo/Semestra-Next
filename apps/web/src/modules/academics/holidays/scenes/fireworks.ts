import {
  between,
  clamp,
  easeOut,
  glow,
  rand,
  at,
  stamp,
  TAU,
  type Scene,
  type Token,
  wash,
} from './stage'

type Kind = 'peony' | 'willow' | 'ring'
type Shell = {
  x: number
  y: number
  delay: number
  kind: Kind
  size: number
  tones: [Token, Token]
}

const SHELLS: Shell[] = [
  { x: 0.7, y: 0.32, delay: 0, kind: 'peony', size: 150, tones: ['subject-1', 'subject-3'] },
  { x: 0.44, y: 0.42, delay: 0.55, kind: 'ring', size: 105, tones: ['subject-7', 'subject-8'] },
  { x: 0.88, y: 0.46, delay: 0.95, kind: 'peony', size: 110, tones: ['subject-9', 'subject-10'] },
  { x: 0.58, y: 0.24, delay: 1.55, kind: 'willow', size: 175, tones: ['subject-3', 'subject-2'] },
  { x: 0.24, y: 0.36, delay: 1.95, kind: 'peony', size: 115, tones: ['subject-6', 'subject-7'] },
  { x: 0.8, y: 0.28, delay: 2.5, kind: 'ring', size: 125, tones: ['subject-10', 'subject-3'] },
  { x: 0.36, y: 0.26, delay: 2.9, kind: 'peony', size: 135, tones: ['subject-8', 'subject-10'] },
  { x: 0.92, y: 0.3, delay: 3.2, kind: 'peony', size: 105, tones: ['subject-2', 'subject-1'] },
  { x: 0.68, y: 0.26, delay: 3.5, kind: 'willow', size: 195, tones: ['subject-3', 'subject-2'] },
]

const RISE = 0.75
/** Each spark's tail is drawn in this many pieces, fainter towards its end. */
const TAIL = 6

/** Shells rise, open and burn out: round ones, tilted rings, and golden ones that hang down. */
export const fireworks: Scene = (stage) => {
  const { ctx, w, h, dark } = stage
  const air = wash(stage, ['subject-9', 'subject-8', 'subject-10'])
  // On a white page the light colors need more body.
  const l = dark ? 0.04 : -0.06
  const shells = SHELLS.map((shell, s) => ({
    ...shell,
    colors: shell.tones.map((tone) => stage.color(tone, { l })) as [string, string],
    flash: glow(stage, shell.tones[0], shell.size * 2.6, { a: 0.5, l: 0.05 }),
    sparks: Array.from({ length: shell.kind === 'willow' ? 64 : 116 }, (_, i) => {
      // Spread over a ball, so the middle fills in like a real shell.
      const a = i * 2.39996
      const up = 1 - (2 * (i + 0.5)) / (shell.kind === 'willow' ? 64 : 116)
      const flat = Math.sqrt(1 - up * up)
      const reach = shell.size * between(i, s + 3, 0.86, 1.06)
      if (shell.kind === 'ring') {
        const b = (i / 116) * TAU
        const inner = i % 3 === 0
        const r = shell.size * (inner ? 0.5 : 1)
        const [cx, cy] = [Math.cos(b) * r, Math.sin(b) * r * 0.42]
        const tilt = s % 2 ? 0.45 : -0.4
        return {
          x: cx * Math.cos(tilt) - cy * Math.sin(tilt),
          y: cx * Math.sin(tilt) + cy * Math.cos(tilt),
          tone: inner ? 1 : 0,
        }
      }
      return { x: Math.cos(a) * flat * reach, y: up * reach, tone: i % 3 === 0 ? 1 : 0 }
    }),
  }))

  return (t) => {
    air(t)
    ctx.lineCap = 'round'
    if (dark) ctx.globalCompositeOperation = 'lighter'
    shells.forEach((shell, s) => {
      const age = t - shell.delay
      const [cx, cy] = [shell.x * w, shell.y * h]
      if (age < 0) return
      if (age < RISE + 0.15) {
        const height = (time: number) => h + 20 + (cy - h - 20) * easeOut(time / RISE)
        for (let k = 0; k < 8; k++) {
          const [from, to] = [clamp(age - k * 0.022), clamp(age - (k + 1) * 0.022)]
          ctx.globalAlpha = (1 - k / 8) * clamp((RISE + 0.15 - age) / 0.15)
          ctx.lineWidth = 2.6 - k * 0.25
          ctx.strokeStyle = shell.colors[0]
          ctx.beginPath()
          ctx.moveTo(cx + Math.sin(from * 9 + s) * 2, height(from))
          ctx.lineTo(cx + Math.sin(to * 9 + s) * 2, height(to))
          ctx.stroke()
        }
      }
      const b = age - RISE
      const willow = shell.kind === 'willow'
      const life = willow ? 2.6 : 1.9
      if (b < 0 || b > life) return
      at(
        ctx,
        { x: cx, y: cy, sx: easeOut(b / 0.5), sy: easeOut(b / 0.5), alpha: 1 - b / 1.5 },
        () => stamp(ctx, shell.flash),
      )
      const drag = willow ? 1.9 : 2.5
      const reach = (time: number) => 1 - Math.exp(-drag * Math.max(0, time))
      const drop = (time: number) => (willow ? 26 : 20) * Math.max(0, time) ** 2
      const tail = (willow ? 0.75 : 0.42) / TAIL
      const fade = 1 - clamp((b - life * 0.45) / (life * 0.55)) ** 1.5
      for (const tone of [0, 1] as const) {
        ctx.strokeStyle = shell.colors[tone]
        for (let k = TAIL - 1; k >= 0; k--) {
          ctx.globalAlpha = fade * (1 - k / TAIL) ** 1.3
          ctx.lineWidth = (willow ? 1.9 : 2.5) * (1 - k / (TAIL + 2))
          const [r0, r1] = [reach(b - k * tail), reach(b - (k + 1) * tail)]
          const [d0, d1] = [drop(b - k * tail), drop(b - (k + 1) * tail)]
          ctx.beginPath()
          for (const spark of shell.sparks) {
            if (spark.tone !== tone) continue
            ctx.moveTo(cx + spark.x * r0, cy + spark.y * r0 + d0)
            ctx.lineTo(cx + spark.x * r1, cy + spark.y * r1 + d1)
          }
          ctx.stroke()
        }
      }
      // Glitter left where the sparks burn out.
      if (b < life * 0.4) return
      const tick = Math.floor(t * 14)
      ctx.fillStyle = shell.colors[1]
      ctx.beginPath()
      shell.sparks.forEach((spark, i) => {
        if (rand(i, tick + s) < 0.62) return
        const [x, y] = [cx + spark.x * reach(b) * 0.96, cy + spark.y * reach(b) * 0.96 + drop(b)]
        ctx.moveTo(x + 1.6, y)
        ctx.arc(x, y, 1.6, 0, TAU)
      })
      ctx.globalAlpha = clamp((life - b) / 0.5)
      ctx.fill()
    })
    ctx.globalAlpha = 1
    ctx.globalCompositeOperation = 'source-over'
  }
}
