import {
  at,
  between,
  easeBack,
  easeInOut,
  easeOut,
  envelope,
  falling,
  glow,
  petal,
  rand,
  type Scene,
  type Sprite,
  type Stage,
  stamp,
  TAU,
  wash,
} from './stage'

/** A five-petalled plum blossom. */
function blossom(stage: Stage, size: number): Sprite {
  const { color } = stage
  return stage.sprite(size, size, (g) => {
    const r = size / 2
    for (let i = 0; i < 5; i++) {
      g.save()
      g.rotate((i / 5) * TAU)
      petal(g, r * 0.94, r * 0.62)
      const fill = g.createRadialGradient(0, 0, 0, 0, -r * 0.3, r)
      fill.addColorStop(0, color('subject-1', { l: 0.02 }))
      fill.addColorStop(0.45, color('subject-11'))
      fill.addColorStop(1, color('subject-11', { l: 0.12 }))
      g.fillStyle = fill
      g.fill()
      g.restore()
    }
    g.strokeStyle = g.fillStyle = color('subject-3')
    g.lineWidth = size / 40
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * TAU
      const reach = r * (i % 2 ? 0.36 : 0.46)
      g.beginPath()
      g.moveTo(0, 0)
      g.lineTo(Math.cos(a) * reach, Math.sin(a) * reach)
      g.stroke()
      g.beginPath()
      g.arc(Math.cos(a) * reach, Math.sin(a) * reach, size / 32, 0, TAU)
      g.fill()
    }
  })
}

/** A red silk lantern with gold caps, 100 × 100; its tassel is drawn live. */
function silk(stage: Stage): Sprite {
  const { color } = stage
  return stage.sprite(110, 104, (g) => {
    const body = g.createRadialGradient(-6, 6, 4, 0, 0, 52)
    body.addColorStop(0, color('subject-2', { l: 0.1 }))
    body.addColorStop(0.35, color('subject-1', { l: 0.06 }))
    body.addColorStop(0.75, color('subject-1', { l: -0.04 }))
    body.addColorStop(1, color('subject-1', { l: -0.17 }))
    g.fillStyle = body
    g.beginPath()
    g.ellipse(0, 0, 48, 38, 0, 0, TAU)
    g.fill()
    g.lineWidth = 1
    g.strokeStyle = color('subject-3', { a: 0.55 })
    for (const rx of [47.5, 38, 25, 9]) {
      g.beginPath()
      g.ellipse(0, 0, rx, 38, 0, 0, TAU)
      g.stroke()
    }
    // Light along the upper left of the silk.
    const shine = g.createRadialGradient(-20, -18, 0, -20, -18, 26)
    shine.addColorStop(0, color('subject-3', { l: 0.12, a: 0.5 }))
    shine.addColorStop(1, color('subject-3', { l: 0.12, a: 0 }))
    g.fillStyle = shine
    g.beginPath()
    g.ellipse(-20, -18, 24, 15, -0.5, 0, TAU)
    g.fill()
    const gold = g.createLinearGradient(-20, 0, 20, 0)
    gold.addColorStop(0, color('subject-2', { l: -0.1 }))
    gold.addColorStop(0.4, color('subject-3', { l: 0.08 }))
    gold.addColorStop(1, color('subject-2', { l: -0.08 }))
    g.fillStyle = gold
    for (const [x, y, w, h] of [
      [-19, -42, 38, 7],
      [-13, -47, 26, 5],
      [-19, 35, 38, 7],
      [-13, 42, 26, 5],
    ] as const) {
      g.beginPath()
      g.roundRect(x, y, w, h, 2)
      g.fill()
    }
  })
}

const HUNG = [
  { x: 0.4, cord: 34, scale: 0.6, delay: 0.5 },
  { x: 0.5, cord: 92, scale: 0.86, delay: 0.25 },
  { x: 0.61, cord: 48, scale: 1.12, delay: 0 },
  { x: 0.71, cord: 128, scale: 0.72, delay: 0.4 },
]

/** The plum branch from the top right corner: strokes with their start on the growing time. */
const TWIGS = [
  { d: [0, 10, -90, 60, -190, 62, -310, 118], width: 9, from: 0, to: 1.3 },
  { d: [-96, 49, -140, 100, -150, 140, -205, 178], width: 5, from: 0.55, to: 1.5 },
  { d: [-190, 71, -230, 50, -260, 34, -318, 40], width: 4, from: 0.8, to: 1.6 },
  { d: [-50, 34, -70, 90, -62, 130, -92, 176], width: 4, from: 0.4, to: 1.3 },
] as const

const bezier = (a: number, b: number, c: number, d: number, p: number) => {
  const q = 1 - p
  return a * q ** 3 + 3 * b * q * q * p + 3 * c * q * p * p + d * p ** 3
}

function onTwig(d: (typeof TWIGS)[number]['d'], p: number): [number, number] {
  return [bezier(d[0], d[2], d[4], d[6], p), bezier(d[1], d[3], d[5], d[7], p)]
}

/** Spring Festival: silk lanterns swinging in, a plum branch coming into bloom, petals falling. */
export const spring: Scene = (stage) => {
  const { ctx, w, color, dark } = stage
  const air = wash(stage, ['subject-3', 'subject-1', 'subject-11'])
  const lantern = silk(stage)
  const halo = glow(stage, 'subject-2', 260, { a: 0.5 })
  const flower = blossom(stage, 40)
  const loose = stage.sprite(20, 20, (g) => {
    g.translate(0, 8)
    petal(g, 16, 11)
    const fill = g.createLinearGradient(0, 0, 0, -16)
    fill.addColorStop(0, color('subject-1', { l: 0.06 }))
    fill.addColorStop(1, color('subject-11', { l: 0.04 }))
    g.fillStyle = fill
    g.fill()
  })
  const cord = color('subject-3', { l: -0.08 })
  const bark = color('subject-2', { l: dark ? -0.32 : -0.36, c: 0.38 })
  const strand = color('subject-1', { l: -0.02 })
  const blooms = TWIGS.flatMap((twig, n) =>
    Array.from({ length: n === 0 ? 7 : 4 }, (_, i) => {
      const p = n === 0 ? 0.2 + i * 0.133 : 0.4 + i * 0.2
      const [x, y] = onTwig(twig.d, Math.min(1, p))
      const k = n * 10 + i
      return {
        x: x + between(k, 1, -9, 9),
        y: y + between(k, 2, -11, 7),
        size: between(k, 3, 0.55, 1.1),
        open: twig.from + (twig.to - twig.from) * p + 0.25,
        rotate: rand(k, 4) * TAU,
      }
    }),
  )
  const branch = Math.min(1.15, Math.max(0.7, w / 1050))

  return (t) => {
    air(t)
    at(ctx, { x: w + 6, y: -6, sx: branch, sy: branch, rotate: Math.sin(t * 0.9) * 0.012 }, () => {
      ctx.strokeStyle = bark
      ctx.lineCap = 'round'
      for (const twig of TWIGS) {
        const grown = easeInOut((t - twig.from) / (twig.to - twig.from))
        for (let k = 0; k < 24 * grown; k++) {
          const [a, b] = [k / 24, Math.min(grown, (k + 1) / 24)]
          ctx.lineWidth = twig.width * (1 - a * 0.75)
          ctx.beginPath()
          ctx.moveTo(...onTwig(twig.d, a))
          ctx.lineTo(...onTwig(twig.d, b))
          ctx.stroke()
        }
      }
      for (const bloom of blooms) {
        const open = easeBack((t - bloom.open) / 0.7) * bloom.size
        if (t < bloom.open) continue
        at(ctx, { x: bloom.x, y: bloom.y, rotate: bloom.rotate, sx: open, sy: open }, () =>
          stamp(ctx, flower),
        )
      }
    })

    for (const [i, hung] of HUNG.entries()) {
      const age = t - hung.delay
      if (age < 0) continue
      const down = easeBack(age / 1.1)
      const swing = (time: number) =>
        0.22 * Math.exp(-0.55 * time) * Math.sin(2.5 * time + i) + 0.03 * Math.sin(1.3 * time + i)
      at(
        ctx,
        {
          x: hung.x * w,
          y: -260 * (1 - down) - 6,
          rotate: swing(age),
          sx: hung.scale,
          sy: hung.scale,
        },
        () => {
          const y = hung.cord + 48
          ctx.strokeStyle = cord
          ctx.lineWidth = 1.6
          ctx.beginPath()
          ctx.moveTo(0, -80)
          ctx.lineTo(0, hung.cord)
          ctx.stroke()
          at(ctx, { x: 0, y, alpha: 0.75 + 0.2 * Math.sin(t * 2.2 + i * 2) }, () =>
            stamp(ctx, halo),
          )
          at(ctx, { x: 0, y }, () => stamp(ctx, lantern))
          // The tassel follows the lantern a moment later.
          at(ctx, { x: 0, y: y + 47, rotate: (swing(age - 0.28) - swing(age)) * 1.6 }, () => {
            ctx.fillStyle = cord
            ctx.beginPath()
            ctx.arc(0, 5, 4, 0, TAU)
            ctx.fill()
            ctx.strokeStyle = strand
            ctx.lineWidth = 1.3
            for (let k = -4; k <= 4; k++) {
              ctx.beginPath()
              ctx.moveTo(k * 0.6, 8)
              ctx.quadraticCurveTo(k * 1.5, 24, k * 1.7 + Math.sin(t * 3 + k * 0.5) * 1.6, 44)
              ctx.stroke()
            }
          })
        },
      )
    }

    for (let i = 0; i < 26; i++) {
      const f = falling(i, t - 0.9 - rand(i, 5) * 2.4, stage, between(i, 6, 3.4, 4.8))
      const size = between(i, 7, 0.6, 1.15)
      at(ctx, { ...f, sx: size * f.turn, sy: size }, () => stamp(ctx, loose))
    }
  }
}

/** The Lantern Festival: paper sky lanterns let go into the evening, near and far. */
export const skyLanterns: Scene = (stage) => {
  const { ctx, w, h, color, dark } = stage
  const air = wash(stage, ['subject-9', 'subject-2', 'subject-11'], 1.1)
  const halo = glow(stage, 'subject-2', 200, { a: dark ? 0.55 : 0.42 })
  const paper = stage.sprite(70, 90, (g) => {
    const body = g.createLinearGradient(0, -40, 0, 36)
    body.addColorStop(0, color('subject-1', { l: 0.02 }))
    body.addColorStop(0.45, color('subject-2', { l: 0.02 }))
    body.addColorStop(0.85, color('subject-3', { l: 0.06 }))
    body.addColorStop(1, color('subject-3', { l: 0.12 }))
    g.fillStyle = body
    g.beginPath()
    g.moveTo(-19, 34)
    g.bezierCurveTo(-24, 10, -36, -14, -29, -28)
    g.quadraticCurveTo(-20, -42, 0, -42)
    g.quadraticCurveTo(20, -42, 29, -28)
    g.bezierCurveTo(36, -14, 24, 10, 19, 34)
    g.quadraticCurveTo(0, 40, -19, 34)
    g.fill()
    // The folds of the paper, and the flame seen through it.
    g.strokeStyle = color('subject-1', { l: -0.08, a: 0.28 })
    g.lineWidth = 1
    for (const side of [-1, 1]) {
      g.beginPath()
      g.moveTo(side * 6, 36)
      g.bezierCurveTo(side * 8, 10, side * 14, -20, side * 9, -41)
      g.stroke()
    }
    const flame = g.createRadialGradient(0, 24, 0, 0, 24, 30)
    flame.addColorStop(0, color('subject-3', { l: 0.18, a: 0.95 }))
    flame.addColorStop(1, color('subject-3', { l: 0.12, a: 0 }))
    g.fillStyle = flame
    g.fillRect(-24, -8, 48, 44)
    g.strokeStyle = color('subject-2', { l: -0.2 })
    g.lineWidth = 2
    g.beginPath()
    g.ellipse(0, 35, 19, 3.6, 0, 0, TAU)
    g.stroke()
  })
  // Far ones first, so near ones pass in front.
  const sky = Array.from({ length: 24 }, (_, i) => {
    const near = i / 23
    return {
      x: ((i * 0.618) % 1) * 0.96 + 0.02,
      scale: 0.24 + near ** 1.6 * 0.95,
      delay: rand(i, 2) * 3 - (1 - near) * 0.8,
      rise: 5.2 - near * 0.8,
    }
  })

  return (t) => {
    air(t)
    sky.forEach((it, i) => {
      const age = t - it.delay
      if (age < 0) return
      const p = age / it.rise
      const x = it.x * w + Math.sin(age * 0.8 + i) * 16 * it.scale + p * 40
      const y = h + 60 - easeOut(p * 0.62) * (h + 150) * (0.72 + rand(i, 3) * 0.42)
      const place = { x, y, alpha: envelope(age, it.rise + 2, 0.5, 1) * (0.55 + it.scale * 0.5) }
      at(
        ctx,
        { ...place, sx: it.scale, sy: it.scale, rotate: Math.sin(age * 1.1 + i) * 0.07 },
        () => {
          at(ctx, { x: 0, y: 14, alpha: 0.8 + 0.2 * Math.sin(t * 7 + i * 3) }, () =>
            stamp(ctx, halo),
          )
          stamp(ctx, paper)
        },
      )
    })
  }
}
