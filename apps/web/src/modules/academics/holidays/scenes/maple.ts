import { at, between, falling, glow, rand, type Scene, stamp, type Token, wash } from './stage'

/** Half a maple leaf from its tip down to the stem, 100 high; the other half mirrors it. */
const HALF = [
  [0, -50],
  [7, -35],
  [15, -39],
  [12, -13],
  [25, -27],
  [28, -20],
  [44, -23],
  [39, -8],
  [46, -3],
  [24, 15],
  [27, 23],
  [4, 20],
] as const

const VEINS = [
  [0, -42],
  [35, -17],
  [-35, -17],
  [21, 16],
  [-21, 16],
] as const

/** Thanksgiving: maple leaves turning over as they come down through warm light. */
export const maple: Scene = (stage) => {
  const { ctx, w, color } = stage
  const air = wash(stage, ['subject-3', 'subject-2', 'subject-1'])
  const tones: [Token, Token][] = [
    ['subject-1', 'subject-2'],
    ['subject-2', 'subject-3'],
    ['subject-1', 'subject-1'],
    ['subject-3', 'subject-2'],
  ]
  const leaves = tones.map(([edge, heartwood]) =>
    stage.sprite(100, 116, (g) => {
      g.translate(0, -6)
      g.beginPath()
      g.moveTo(...HALF[0])
      const outline = [...HALF, ...HALF.map(([x, y]) => [-x, y] as const).reverse()]
      let [px, py] = outline[0] ?? [0, 0]
      for (const [x, y] of outline.slice(1)) {
        // The edge dips in a little between the points.
        g.quadraticCurveTo((px + x) / 2 - x * 0.05, (py + y) / 2 + 1, x, y)
        px = x
        py = y
      }
      g.closePath()
      const fill = g.createRadialGradient(0, 14, 4, 0, -2, 54)
      fill.addColorStop(0, color(heartwood, { l: 0.06 }))
      fill.addColorStop(0.55, color(edge, { l: 0.02 }))
      fill.addColorStop(1, color(edge, { l: -0.1 }))
      g.fillStyle = fill
      g.fill()
      g.lineCap = 'round'
      g.strokeStyle = color(edge, { l: -0.16, a: 0.6 })
      g.lineWidth = 1.4
      for (const [x, y] of VEINS) {
        g.beginPath()
        g.moveTo(0, 19)
        g.lineTo(x, y)
        g.stroke()
        for (const p of [0.45, 0.68]) {
          for (const side of [-1, 1]) {
            const a = Math.atan2(y - 19, x) + side * 0.7
            const [vx, vy] = [x * p, 19 + (y - 19) * p]
            g.beginPath()
            g.moveTo(vx, vy)
            g.lineTo(vx + Math.cos(a) * 9, vy + Math.sin(a) * 9)
            g.stroke()
          }
        }
      }
      g.strokeStyle = color(edge, { l: -0.14 })
      g.lineWidth = 2.6
      g.beginPath()
      g.moveTo(0, 18)
      g.quadraticCurveTo(2, 38, 7, 54)
      g.stroke()
    }),
  )
  const mote = glow(stage, 'subject-3', 18, { a: 0.9 })
  const count = Math.round(Math.min(46, w / 26))

  return (t) => {
    air(t)
    for (let i = 0; i < 30; i++) {
      const f = falling(i + 100, t * 0.7 + rand(i, 8) * 2, stage, 6)
      at(ctx, { x: f.x, y: f.y, alpha: f.alpha * (0.4 + 0.6 * Math.sin(t * 2 + i) ** 2) }, () =>
        stamp(ctx, mote),
      )
    }
    for (let i = 0; i < count; i++) {
      const leaf = leaves[i % leaves.length]
      if (!leaf) continue
      const near = i / count
      const age = t - rand(i, 5) * 2.7
      const f = falling(i, age, stage, 4.9 - near * 1.2)
      const size = 0.18 + near ** 1.7 * 0.55
      // A gust carries them all to the right for a moment.
      const gust = 90 * Math.exp(-((t - 3) ** 2) / 0.9) * between(i, 9, 0.5, 1.2)
      at(ctx, { ...f, x: f.x + gust, sx: size * f.turn, sy: size }, () => stamp(ctx, leaf))
    }
  }
}
