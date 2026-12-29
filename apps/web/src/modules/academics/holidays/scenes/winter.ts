import {
  at,
  between,
  clamp,
  easeBack,
  envelope,
  glow,
  rand,
  type Scene,
  stamp,
  TAU,
  type Token,
  wash,
} from './stage'

const BULBS: Token[] = ['subject-1', 'subject-3', 'subject-5', 'subject-8', 'subject-2']

/** Christmas: a fir garland with lights that come on one by one, and snow at three distances. */
export const winter: Scene = (stage) => {
  const { ctx, w, h, color, dark } = stage
  const air = wash(stage, ['subject-7', 'subject-6', 'subject-7'], 1.1)
  const swags = Math.max(2, Math.round(w / 330))
  const span = w / swags
  /** The garland's height at `x`: hung from points `span` apart. */
  const hang = (x: number) => {
    const p = (((x % span) + span) % span) / span
    return 24 + 4 * p * (1 - p) * 52
  }

  const garland = stage.sprite(w, 200, (g) => {
    g.translate(-w / 2, -100)
    g.lineCap = 'round'
    const greens = [-0.14, -0.06, 0.02, 0.1].map((l) => color('subject-5', { l }))
    greens.forEach((green, layer) => {
      g.strokeStyle = green
      g.lineWidth = 1.5
      g.beginPath()
      for (let x = -10, i = 0; x < w + 10; x += 1.5, i++) {
        const y = hang(x)
        const slope = Math.atan2(hang(x + 1) - y, 1)
        const side = i % 2 ? 1 : -1
        const a = slope + side * between(i, layer + 1, 0.5, 1.5)
        const length = between(i, layer + 9, 9, 17) - layer * 1.6
        g.moveTo(x, y)
        g.lineTo(x + Math.cos(a) * length, y + Math.sin(a) * length)
      }
      g.stroke()
    })
    // Red berries, and a bow where it is hung up.
    for (let x = 14, i = 0; x < w; x += 46, i++) {
      for (let k = 0; k < 3; k++) {
        const [bx, by] = [x + between(i * 3 + k, 5, -6, 6), hang(x) + between(i * 3 + k, 6, -5, 6)]
        g.fillStyle = color('subject-1', { l: -0.06 })
        g.beginPath()
        g.arc(bx, by, 2.8, 0, TAU)
        g.fill()
        g.fillStyle = color('subject-11', { l: 0.1 })
        g.beginPath()
        g.arc(bx - 0.9, by - 0.9, 0.8, 0, TAU)
        g.fill()
      }
    }
    for (let n = 1; n < swags; n++) {
      g.save()
      g.translate(n * span, 26)
      for (const side of [-1, 1]) {
        g.save()
        g.scale(side, 1)
        const silk = g.createLinearGradient(0, -14, 30, 14)
        silk.addColorStop(0, color('subject-1', { l: -0.12 }))
        silk.addColorStop(0.5, color('subject-1', { l: 0.06 }))
        silk.addColorStop(1, color('subject-1', { l: -0.1 }))
        g.fillStyle = silk
        g.beginPath()
        g.moveTo(2, 2)
        g.bezierCurveTo(8, 18, 14, 34, 22, 46)
        g.lineTo(15, 43)
        g.lineTo(11, 50)
        g.bezierCurveTo(8, 34, 2, 18, -1, 4)
        g.fill()
        g.beginPath()
        g.moveTo(0, 0)
        g.bezierCurveTo(12, -22, 32, -16, 29, 0)
        g.bezierCurveTo(30, 15, 12, 14, 0, 0)
        g.fill()
        g.fillStyle = color('subject-1', { l: -0.2, a: 0.55 })
        g.beginPath()
        g.moveTo(3, 0)
        g.bezierCurveTo(12, -9, 23, -8, 22, 0)
        g.bezierCurveTo(22, 7, 12, 7, 3, 0)
        g.fill()
        g.restore()
      }
      g.fillStyle = color('subject-1', { l: 0.02 })
      g.beginPath()
      g.roundRect(-6, -7, 12, 14, 5)
      g.fill()
      g.restore()
    }
  })

  const bulbs = Array.from({ length: Math.floor(w / 41) }, (_, i) => {
    const x = 24 + i * 41
    return { x, y: hang(x) + 9, tone: i % BULBS.length }
    // None on the bows.
  }).filter(({ x }) => Math.abs(x - Math.round(x / span) * span) > 34 || x < 34 || x > w - 34)
  const lit = BULBS.map((token) => ({
    halo: glow(stage, token, 90, { a: dark ? 0.75 : 0.6, l: 0.06 }),
    bulb: stage.sprite(16, 24, (g) => {
      g.fillStyle = color('subject-5', { l: -0.2 })
      g.fillRect(-2.6, -10, 5.2, 5)
      const glass = g.createRadialGradient(-1.5, -1, 0, 0, 1, 9)
      glass.addColorStop(0, color(token, { l: 0.24 }))
      glass.addColorStop(0.5, color(token, { l: 0.05 }))
      glass.addColorStop(1, color(token, { l: -0.08 }))
      g.fillStyle = glass
      g.beginPath()
      g.moveTo(-3, -5)
      g.bezierCurveTo(-8, 2, -5, 8, 0, 10)
      g.bezierCurveTo(5, 8, 8, 2, 3, -5)
      g.fill()
    }),
  }))

  const ice = dark ? { l: 0.08, c: 0.4 } : { l: -0.06, c: 0.75 }
  const soft = glow(stage, 'subject-7', 26, { ...ice, a: 0.95 })
  const crystal = stage.sprite(44, 44, (g) => {
    g.strokeStyle = color('subject-7', ice)
    g.lineCap = 'round'
    for (let i = 0; i < 6; i++) {
      g.save()
      g.rotate((i / 6) * TAU)
      g.lineWidth = 1.7
      g.beginPath()
      g.moveTo(0, 0)
      g.lineTo(0, -20)
      g.stroke()
      g.lineWidth = 1.3
      g.beginPath()
      for (const [y, reach] of [
        [-7, 4],
        [-12, 6],
        [-16.5, 3.4],
      ] as const) {
        g.moveTo(-reach, y - reach * 0.7)
        g.lineTo(0, y)
        g.lineTo(reach, y - reach * 0.7)
      }
      g.stroke()
      g.restore()
    }
  })
  const flakes = Math.round(Math.min(180, w / 7))

  return (t) => {
    air(t)
    for (let i = 0; i < flakes; i++) {
      const depth = rand(i, 1)
      const crystalline = i % 4 === 0
      const age = t - rand(i, 2) * 3.9
      const life = 4.6 - depth * 1.3
      const alpha = envelope(age, life, 0.4, 1) * (0.45 + depth * 0.55)
      if (alpha <= 0) continue
      const size = crystalline ? 0.3 + depth * 0.6 : 0.3 + depth * 0.65
      const x =
        rand(i, 3) * w * 1.1 - w * 0.1 + age * (12 + depth * 16) + Math.sin(age * 1.3 + i) * 14
      const y = 14 + (age / life) * h * (0.8 + depth * 0.3)
      at(ctx, { x, y, sx: size, sy: size, rotate: crystalline ? i + age * 0.6 : 0, alpha }, () =>
        stamp(ctx, crystalline ? crystal : soft),
      )
    }

    const drop = easeBack(t / 1.2)
    at(ctx, { x: 0, y: -130 * (1 - drop) - 6 }, () => {
      at(ctx, { x: w / 2, y: 100 }, () => stamp(ctx, garland))
      for (const [i, bulb] of bulbs.entries()) {
        const on = clamp((t - 0.9 - (bulb.x / w) * 0.9) / 0.25)
        const look = lit[bulb.tone]
        if (!look) continue
        const twinkle = 0.62 + 0.38 * Math.sin(t * 3.2 + i * 2.4)
        at(ctx, { x: bulb.x, y: bulb.y, alpha: on * twinkle }, () => stamp(ctx, look.halo))
        at(
          ctx,
          { x: bulb.x, y: bulb.y, alpha: 0.5 + on * 0.5, rotate: Math.sin(i * 5) * 0.35 },
          () => stamp(ctx, look.bulb),
        )
      }
    })
  }
}
