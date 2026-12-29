import {
  at,
  between,
  clamp,
  easeOut,
  envelope,
  rand,
  type Scene,
  type Stage,
  stamp,
  TAU,
  type Token,
  wash,
} from './stage'

/** A puffy cloud. */
function cloud(stage: Stage) {
  const { color, dark } = stage
  return stage.sprite(240, 120, (g) => {
    const fill = g.createLinearGradient(0, -50, 0, 40)
    fill.addColorStop(0, color('subject-7', { l: dark ? -0.42 : 0.17, c: 0.4 }))
    fill.addColorStop(1, color('subject-7', { l: dark ? -0.54 : 0.09, c: 0.6 }))
    g.fillStyle = fill
    g.beginPath()
    for (const [x, y, r] of [
      [-66, 14, 24],
      [-32, -4, 34],
      [14, -14, 42],
      [54, 4, 30],
      [82, 18, 20],
    ] as const) {
      g.moveTo(x + r, y)
      g.arc(x, y, r, 0, TAU)
    }
    g.roundRect(-90, 8, 192, 30, 15)
    g.fill()
  })
}

/** The first plane's way across, with a loop in the middle: where it is at `p` (0–1). */
function looping(p: number, w: number, h: number): [number, number] {
  const [before, after] = [0.36, 0.7]
  const r = h * 0.16
  const a = clamp((p - before) / (after - before)) * TAU
  const run = p < before ? p / before : 1 + Math.max(0, p - after) / (1 - after)
  const y = run < 1 ? 0.52 + 0.12 * Math.cos(run * Math.PI) : 0.4 - 0.3 * (run - 1) ** 2
  return [-80 + run * (w * 0.56 + 80) + Math.sin(a) * r, y * h - (1 - Math.cos(a)) * r]
}

/** The planes behind it rise and dip instead. */
function gliding(p: number, w: number, h: number): [number, number] {
  return [-80 + p * (w + 180), h * (0.5 - p * 0.18 + 0.07 * Math.sin(p * 8))]
}

/** The first day of a term: a paper plane loops through the clouds, two more follow it. */
export const firstDay: Scene = (stage) => {
  const { ctx, w, h, color, dark } = stage
  const air = wash(stage, ['subject-7', 'subject-8', 'subject-6'])
  const puff = cloud(stage)
  const paper = dark ? 0.04 : 0.19
  const [top, fold, under] = [
    color('subject-7', { l: paper, c: 0.25 }),
    color('subject-7', { l: paper - 0.12, c: 0.6 }),
    color('subject-8', { l: dark ? 0.02 : 0.2, c: 0.7 }),
  ]
  const edge = color('subject-8', { a: 0.5 })
  const trail = color('subject-8', { a: 0.55 })

  /** A folded plane flying to the right, 70 long. */
  const plane = () => {
    const faces: [string, number[]][] = [
      [under, [36, 0, -30, 6, -20, 22]],
      [fold, [36, 0, -34, 2, -20, 22]],
      [top, [36, 0, -38, -24, -28, 3]],
      [fold, [36, 0, -28, 3, -22, 9]],
    ]
    ctx.lineWidth = 1
    ctx.lineJoin = 'round'
    ctx.strokeStyle = edge
    for (const [fill, [ax = 0, ay = 0, bx = 0, by = 0, cx = 0, cy = 0]] of faces) {
      ctx.beginPath()
      ctx.moveTo(ax, ay)
      ctx.lineTo(bx, by)
      ctx.lineTo(cx, cy)
      ctx.closePath()
      ctx.fillStyle = fill
      ctx.fill()
      ctx.stroke()
    }
  }
  const planes = [
    { delay: 1.5, seconds: 4.3, size: 0.52, dy: -0.16, path: gliding },
    { delay: 1, seconds: 4.4, size: 0.66, dy: 0.2, path: gliding },
    { delay: 0.2, seconds: 5.2, size: 1.25, dy: 0, path: looping },
  ]

  return (t) => {
    air(t)
    for (let i = 0; i < 6; i++) {
      const size = between(i, 1, 0.45, 1.05)
      const x = w * ((i * 0.37 + 0.12) % 1) - t * 16 * size
      const y = h * between(i, 2, 0.12, 0.62) + (1 - easeOut(t / 1.4)) * 50
      at(ctx, { x, y, sx: size, sy: size, alpha: easeOut(t / 1.2) * 0.85 }, () => stamp(ctx, puff))
    }
    for (const it of planes) {
      const p = (t - it.delay) / it.seconds
      if (p < 0 || p > 1.05) continue
      const where = (q: number): [number, number] => {
        const [x, y] = it.path(q, w, h)
        return [x, y + it.dy * h]
      }
      // The dashes stay in the air where the plane passed, and fade behind it.
      ctx.strokeStyle = trail
      ctx.lineCap = 'round'
      ctx.lineWidth = 2.4 * it.size
      const dash = 0.009
      for (let k = Math.max(0, Math.ceil((p - 0.34) / dash)); k * dash < p - 0.03; k++) {
        if (k % 2) continue
        ctx.globalAlpha = 1 - (p - k * dash) / 0.34
        ctx.beginPath()
        ctx.moveTo(...where(k * dash))
        ctx.lineTo(...where((k + 1) * dash))
        ctx.stroke()
      }
      ctx.globalAlpha = 1
      const [x, y] = where(p)
      const [nx, ny] = where(p + 0.004)
      at(ctx, { x, y, rotate: Math.atan2(ny - y, nx - x), sx: it.size, sy: it.size }, plane)
    }
  }
}

const PAPER: Token[] = [
  'subject-1',
  'subject-3',
  'subject-4',
  'subject-7',
  'subject-9',
  'subject-10',
  'subject-2',
]

/** The last day of a term: caps thrown in the air, confetti and streamers from both sides. */
export const lastDay: Scene = (stage) => {
  const { ctx, w, h, color, dark } = stage
  const air = wash(stage, ['subject-3', 'subject-9', 'subject-7'])
  const papers = PAPER.map((token) => ({
    front: color(token),
    back: color(token, { l: -0.1 }),
  }))
  const cap = stage.sprite(120, 100, (g) => {
    const cloth = dark ? 0 : -0.12
    const under = g.createLinearGradient(-28, 0, 28, 0)
    under.addColorStop(0, color('subject-8', { l: cloth - 0.12 }))
    under.addColorStop(0.5, color('subject-8', { l: cloth }))
    under.addColorStop(1, color('subject-8', { l: cloth - 0.14 }))
    g.fillStyle = under
    g.beginPath()
    g.moveTo(-28, -2)
    g.lineTo(-28, 20)
    g.quadraticCurveTo(0, 36, 28, 20)
    g.lineTo(28, -2)
    g.fill()
    const board = g.createLinearGradient(-40, -30, 40, 16)
    board.addColorStop(0, color('subject-8', { l: cloth + 0.13 }))
    board.addColorStop(1, color('subject-8', { l: cloth + 0.01 }))
    g.fillStyle = board
    g.beginPath()
    g.moveTo(0, -30)
    g.lineTo(54, -8)
    g.lineTo(0, 14)
    g.lineTo(-54, -8)
    g.closePath()
    g.fill()
    g.strokeStyle = color('subject-8', { l: cloth + 0.2, a: 0.7 })
    g.stroke()
    g.strokeStyle = g.fillStyle = color('subject-3', { l: dark ? 0 : -0.04 })
    g.lineWidth = 2
    g.beginPath()
    g.moveTo(0, -8)
    g.quadraticCurveTo(26, -4, 40, 2)
    g.lineTo(41, 20)
    g.stroke()
    g.beginPath()
    g.moveTo(38, 19)
    g.lineTo(44, 19)
    g.lineTo(47, 38)
    g.lineTo(35, 38)
    g.fill()
    g.beginPath()
    g.ellipse(0, -8, 4, 2.4, 0, 0, TAU)
    g.fill()
  })
  const caps = Array.from({ length: 7 }, (_, i) => ({
    x: 0.14 + i * 0.123 + between(i, 1, -0.03, 0.03),
    delay: 0.25 + rand(i, 2) * 0.9 + (i % 2) * 0.7,
    height: h * between(i, 3, 0.62, 0.95),
    size: between(i, 4, 0.5, 0.95),
    spin: between(i, 5, -1.5, 1.5),
  }))
  const pieces = Array.from({ length: Math.round(Math.min(190, w / 6)) }, (_, i) => {
    const left = i % 2 === 0
    const a = ((left ? -58 : -122) + between(i, 6, -26, 26)) * (Math.PI / 180)
    const speed = between(i, 7, 0.35, 1.15)
    return {
      from: left ? -10 : w + 10,
      dx: Math.cos(a) * speed * w * 0.75,
      dy: Math.sin(a) * speed * h * 0.95,
      delay: (i % 3 === 0 ? 1.9 : 0.1) + rand(i, 8) * 0.35,
      paper: papers[i % papers.length],
      kind: i % 9 === 0 ? 'streamer' : i % 4 === 0 ? 'round' : 'strip',
    }
  })

  return (t) => {
    air(t)
    pieces.forEach((it, i) => {
      const age = t - it.delay
      const alpha = envelope(age, 4.3, 0.08, 1.1)
      if (alpha <= 0 || !it.paper) return
      const out = 1 - Math.exp(-2.3 * age)
      const x = it.from + it.dx * out + Math.sin(age * 2.4 + i) * 12 * out
      const y = h * 0.86 + it.dy * out + 32 * age ** 1.9 * between(i, 9, 0.6, 1.2)
      const turn = Math.cos(age * between(i, 10, 4, 9) + i)
      ctx.fillStyle = ctx.strokeStyle = turn > 0 ? it.paper.front : it.paper.back
      if (it.kind === 'streamer') {
        at(ctx, { x, y, rotate: i + age * 0.7, alpha }, () => {
          ctx.lineWidth = 3
          ctx.lineCap = 'round'
          ctx.beginPath()
          for (let k = 0; k <= 22; k++) {
            ctx.lineTo(k * 2.2 - 24, Math.sin(k * 0.62 + age * 6) * (3 + k * 0.22))
          }
          ctx.stroke()
        })
        return
      }
      at(ctx, { x, y, rotate: i + age * between(i, 11, -3, 3), sy: turn, alpha }, () => {
        ctx.beginPath()
        if (it.kind === 'round') ctx.arc(0, 0, 3.8, 0, TAU)
        else ctx.rect(-3, -5.5, 6, 11)
        ctx.fill()
      })
    })
    for (const it of caps) {
      const p = (t - it.delay) / 3.1
      if (p < 0 || p > 1) continue
      const y = h + 60 - 4 * p * (1 - p) * (it.height + 60)
      const place = {
        x: it.x * w + it.spin * p * 34,
        y,
        rotate: Math.sin(p * 5 - 1.6) * it.spin * 0.5,
      }
      at(ctx, { ...place, sx: it.size, sy: it.size }, () => stamp(ctx, cap))
    }
  }
}
