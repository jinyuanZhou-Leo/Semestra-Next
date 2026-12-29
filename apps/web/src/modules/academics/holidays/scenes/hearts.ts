import {
  at,
  between,
  easeOut,
  envelope,
  falling,
  glow,
  petal,
  rand,
  type Scene,
  stamp,
  type Token,
  wash,
} from './stage'

function heart(g: CanvasRenderingContext2D, s: number) {
  g.beginPath()
  g.moveTo(0, s * 0.92)
  g.bezierCurveTo(-s * 0.5, s * 0.52, -s, s * 0.12, -s, -s * 0.36)
  g.bezierCurveTo(-s, -s * 0.98, -s * 0.24, -s * 1.02, 0, -s * 0.46)
  g.bezierCurveTo(s * 0.24, -s * 1.02, s, -s * 0.98, s, -s * 0.36)
  g.bezierCurveTo(s, s * 0.12, s * 0.5, s * 0.52, 0, s * 0.92)
}

/** Valentine's Day: glossy heart balloons going up on their strings, rose petals coming down. */
export const hearts: Scene = (stage) => {
  const { ctx, w, h, color } = stage
  const air = wash(stage, ['subject-11', 'subject-10', 'subject-1'])
  const tones: [Token, number][] = [
    ['subject-1', 1],
    ['subject-10', 0.72],
    ['subject-11', 1],
  ]
  const balloons = tones.map(([token, c]) =>
    stage.sprite(100, 104, (g) => {
      const s = 44
      heart(g, s)
      const skin = g.createRadialGradient(-s * 0.35, -s * 0.45, s * 0.05, 0, 0, s * 1.25)
      skin.addColorStop(0, color(token, { l: 0.17, c }))
      skin.addColorStop(0.4, color(token, { l: 0.03, c }))
      skin.addColorStop(1, color(token, { l: -0.15, c }))
      g.fillStyle = skin
      g.fill()
      g.save()
      g.clip()
      // Light from below, and the window's reflection.
      const under = g.createRadialGradient(s * 0.3, s * 0.5, 0, s * 0.3, s * 0.5, s * 0.7)
      under.addColorStop(0, color('subject-11', { l: 0.08, a: 0.42 }))
      under.addColorStop(1, color('subject-11', { a: 0 }))
      g.fillStyle = under
      g.fillRect(-s, -s, s * 2, s * 2)
      g.restore()
      g.fillStyle = color('subject-11', { l: 0.2, a: 0.75 })
      g.beginPath()
      g.ellipse(-s * 0.54, -s * 0.5, s * 0.2, s * 0.1, -0.75, 0, Math.PI * 2)
      g.fill()
      g.fillStyle = color(token, { l: -0.1, c })
      g.beginPath()
      g.moveTo(0, s * 0.88)
      g.lineTo(-4, s * 1.06)
      g.lineTo(4, s * 1.06)
      g.fill()
    }),
  )
  const string = color('subject-12', { a: 0.55 })
  const rose = stage.sprite(26, 26, (g) => {
    g.translate(0, 11)
    petal(g, 21, 15)
    const fill = g.createLinearGradient(-6, 0, 8, -20)
    fill.addColorStop(0, color('subject-1', { l: -0.08 }))
    fill.addColorStop(1, color('subject-11', { l: -0.06, c: 1.3 }))
    g.fillStyle = fill
    g.fill()
  })
  const light = glow(stage, 'subject-11', 90, { a: 0.6 })
  const count = Math.round(Math.min(20, w / 58))
  const up = Array.from({ length: count }, (_, i) => ({
    x: 0.05 + ((i * 0.618 + 0.3) % 1) * 0.92,
    size: 0.32 + (i / count) ** 1.4 * 0.72,
    delay: rand(i, 2) * 2.3,
    seconds: between(i, 3, 3.8, 4.8),
    tone: i % 3,
  }))

  return (t) => {
    air(t)
    for (let i = 0; i < 18; i++) {
      const alpha = envelope(t - rand(i, 11) * 2, 4.5, 1, 1.5) * between(i, 12, 0.4, 1)
      const size = between(i, 13, 0.5, 1.6)
      const place = { x: rand(i, 14) * w, y: rand(i, 15) * h * 0.9 - t * 8 }
      at(ctx, { ...place, sx: size, sy: size, alpha }, () => stamp(ctx, light))
    }
    for (let i = 0; i < 24; i++) {
      const f = falling(i, t - 0.4 - rand(i, 5) * 2.6, stage, between(i, 6, 3.4, 4.8))
      const size = between(i, 7, 0.5, 1)
      at(ctx, { ...f, sx: size * f.turn, sy: size }, () => stamp(ctx, rose))
    }
    for (const [i, it] of up.entries()) {
      const balloon = balloons[it.tone]
      const age = t - it.delay
      if (age < 0 || !balloon) continue
      const sway = (time: number) => Math.sin(time * 1.3 + i) * 15
      const y = h + 90 - (age / it.seconds) * (h + 260) * (0.75 + 0.25 * easeOut(age))
      const place = { x: it.x * w + sway(age), y, rotate: Math.cos(age * 1.3 + i) * 0.1 }
      at(ctx, { ...place, sx: it.size, sy: it.size, alpha: 0.5 + it.size * 0.6 }, () => {
        ctx.strokeStyle = string
        ctx.lineWidth = 1.3
        ctx.beginPath()
        ctx.moveTo(0, 46)
        const lag = sway(age - 0.5) - sway(age)
        ctx.bezierCurveTo(lag * 0.6, 74, lag * 2 + Math.sin(age * 2 + i) * 6, 100, lag * 2.4, 138)
        ctx.stroke()
        stamp(ctx, balloon)
      })
    }
  }
}
