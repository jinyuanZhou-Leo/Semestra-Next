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
  type Shade,
  type Sprite,
  type Stage,
  stamp,
  TAU,
  type Token,
  wash,
} from './stage'

/** The moon's seas: middle, size and depth, on a disc of radius 1. */
const SEAS = [
  [-0.36, -0.34, 0.34, 0.5],
  [0.02, -0.42, 0.24, 0.4],
  [0.3, -0.2, 0.28, 0.5],
  [0.5, 0.06, 0.2, 0.36],
  [-0.56, 0.06, 0.32, 0.42],
  [-0.34, 0.3, 0.26, 0.34],
  [-0.05, 0.05, 0.2, 0.2],
  [0.12, 0.66, 0.1, 0.3],
] as const

/** A full moon of radius `r` with its seas and a wide halo; `rich` is how deep its color is. */
function fullMoon(stage: Stage, r: number, token: Token, rich: number): Sprite {
  const { color, dark } = stage
  return stage.sprite(r * 5, r * 5, (g) => {
    const halo = g.createRadialGradient(0, 0, r * 0.9, 0, 0, r * 2.5)
    halo.addColorStop(0, color(token, { a: dark ? 0.5 : 0.55 }))
    halo.addColorStop(0.35, color(token, { a: 0.18 }))
    halo.addColorStop(1, color(token, { a: 0 }))
    g.fillStyle = halo
    g.fillRect(-r * 2.5, -r * 2.5, r * 5, r * 5)
    const face = g.createRadialGradient(-r * 0.35, -r * 0.4, r * 0.1, 0, 0, r)
    face.addColorStop(0, color(token, { l: 0.14, c: rich * 0.6 }))
    face.addColorStop(0.7, color(token, { l: 0.09, c: rich * 0.85 }))
    face.addColorStop(1, color(token, { l: 0.01, c: rich }))
    g.beginPath()
    g.arc(0, 0, r, 0, TAU)
    g.fillStyle = face
    g.fill()
    g.clip()
    // Each sea is many soft patches, so its shore is uneven.
    SEAS.forEach(([x, y, size, depth], n) => {
      for (let i = 0; i < 14; i++) {
        const [a, out] = [rand(i, n + 1) * TAU, rand(i, n + 30) * size * 0.75]
        const [sx, sy] = [(x + Math.cos(a) * out) * r, (y + Math.sin(a) * out * 0.8) * r]
        const reach = size * r * between(i, n + 60, 0.5, 1)
        const sea = g.createRadialGradient(sx, sy, 0, sx, sy, reach)
        sea.addColorStop(0, color(token, { l: -0.08, c: rich, a: depth * 0.22 }))
        sea.addColorStop(1, color(token, { l: -0.08, c: rich, a: 0 }))
        g.fillStyle = sea
        g.fillRect(-r, -r, r * 2, r * 2)
      }
    })
  })
}

/** A long bank of cloud made of overlapping soft rounds. */
function cloudBank(stage: Stage, token: Token, shade: Required<Shade>, salt: number): Sprite {
  return stage.sprite(520, 170, (g) => {
    for (let i = 0; i < 26; i++) {
      const p = i / 25
      const r = 24 + Math.sin(p * Math.PI) * between(i, salt, 16, 48)
      const [x, y] = [-200 + p * 400, between(i, salt + 1, -12, 22)]
      const puff = g.createRadialGradient(x, y, 0, x, y, r)
      puff.addColorStop(0, stage.color(token, shade))
      puff.addColorStop(0.5, stage.color(token, { ...shade, a: shade.a * 0.5 }))
      puff.addColorStop(1, stage.color(token, { ...shade, a: 0 }))
      g.fillStyle = puff
      g.fillRect(x - r, y - r, r * 2, r * 2)
    }
  })
}

/** Mid-Autumn: the full moon comes up through drifting clouds, osmanthus blossoms on the wind. */
export const midAutumn: Scene = (stage) => {
  const { ctx, w, h, color, dark } = stage
  const air = wash(stage, ['subject-8', 'subject-9', 'subject-3'], 0.9)
  const r = Math.min(92, h * 0.2)
  const moon = fullMoon(stage, r, 'subject-3', 0.95)
  const banks = [1, 2, 3].map((n) =>
    cloudBank(
      stage,
      n === 2 ? 'subject-9' : 'subject-8',
      dark ? { l: -0.05, c: 0.45, a: 0.24 } : { l: 0.32, c: 0.32, a: 0.42 },
      n * 7,
    ),
  )
  const osmanthus = stage.sprite(24, 24, (g) => {
    for (let i = 0; i < 4; i++) {
      g.save()
      g.rotate((i / 4) * TAU)
      petal(g, 11, 5.2)
      const fill = g.createLinearGradient(0, 0, 0, -11)
      fill.addColorStop(0, color('subject-2'))
      fill.addColorStop(1, color('subject-3', { l: 0.02 }))
      g.fillStyle = fill
      g.fill()
      g.restore()
    }
  })
  const star = glow(stage, 'subject-3', 14)

  return (t) => {
    air(t)
    for (let i = 0; i < 34; i++) {
      const place = { x: rand(i, 1) * w, y: rand(i, 2) * h * 0.6 }
      const alpha = envelope(t - rand(i, 3), 6, 0.8, 1) * (0.4 + 0.6 * Math.sin(t * 2 + i * 2) ** 2)
      const size = between(i, 4, 0.35, 0.9)
      at(ctx, { ...place, alpha, sx: size, sy: size }, () => stamp(ctx, star))
    }
    const [x, y] = [w * 0.76, h * 0.34 + (1 - easeOut(t / 2.4)) * h * 0.55]
    at(ctx, { x, y, alpha: easeOut(t / 1.2) }, () => stamp(ctx, moon))
    banks.forEach((bank, i) => {
      const from = [0.98, 0.5, 0.72][i] ?? 0
      const drift = (i % 2 ? 1 : -1) * (t * 20)
      const place = { x: w * from + drift, y: h * (0.36 + i * 0.1), alpha: easeOut(t / 1.5) }
      const size = 0.8 + i * 0.16
      at(ctx, { ...place, sx: size, sy: size * 0.8 }, () => stamp(ctx, bank))
    })
    for (let i = 0; i < 44; i++) {
      const f = falling(i, t - 0.6 - rand(i, 5) * 2.4, stage, between(i, 6, 3.6, 5))
      const size = between(i, 7, 0.6, 1.2)
      at(ctx, { ...f, sx: size * f.turn, sy: size }, () => stamp(ctx, osmanthus))
    }
  }
}

/** One bat, wings at `flap` (1 up, -1 down), 100 wide, facing the way it flies. */
function bat(g: CanvasRenderingContext2D, flap: number) {
  const tip = -20 * flap
  const mid = -9 * flap - 6
  g.beginPath()
  g.moveTo(0, -9)
  g.lineTo(3.5, -14)
  g.lineTo(5.5, -7)
  for (const side of [1, -1]) {
    const s = (x: number) => x * side
    if (side === 1) {
      g.quadraticCurveTo(s(20), mid - 6, s(28), mid - 8)
      g.quadraticCurveTo(s(42), mid - 4 + tip * 0.4, s(50), tip + 4)
      g.quadraticCurveTo(s(41), tip * 0.7 + 3, s(36), tip * 0.5 + 12)
      g.quadraticCurveTo(s(29), tip * 0.3 + 3, s(22), tip * 0.2 + 13)
      g.quadraticCurveTo(s(14), 3, s(7), 9)
      g.quadraticCurveTo(s(3), 13, 0, 18)
    } else {
      g.quadraticCurveTo(s(3), 13, s(7), 9)
      g.quadraticCurveTo(s(14), 3, s(22), tip * 0.2 + 13)
      g.quadraticCurveTo(s(29), tip * 0.3 + 3, s(36), tip * 0.5 + 12)
      g.quadraticCurveTo(s(41), tip * 0.7 + 3, s(50), tip + 4)
      g.quadraticCurveTo(s(42), mid - 4 + tip * 0.4, s(28), mid - 8)
      g.quadraticCurveTo(s(20), mid - 6, s(5.5), -7)
    }
  }
  g.lineTo(-3.5, -14)
  g.closePath()
  g.fill()
}

/** Halloween: an orange moon in violet mist, a flight of bats crossing it, embers rising. */
export const halloween: Scene = (stage) => {
  const { ctx, w, h, color, dark } = stage
  const air = wash(stage, ['subject-9', 'subject-2', 'subject-9'], 1.25)
  const r = Math.min(100, h * 0.21)
  const moon = fullMoon(stage, r, 'subject-2', 1)
  const mist = [1, 2, 3, 4].map((n) =>
    cloudBank(
      stage,
      'subject-9',
      dark ? { l: -0.24, c: 0.7, a: 0.3 } : { l: 0.1, c: 0.6, a: 0.32 },
      n * 5,
    ),
  )
  const ember = glow(stage, 'subject-2', 16)
  // Light enough to be seen on a dark page, dark enough to be seen on the moon.
  const hide = color('subject-9', dark ? { l: -0.3, c: 0.5 } : { l: -0.36 })
  const flock = Array.from({ length: 17 }, (_, i) => ({
    delay: 0.5 + rand(i, 1) * 2.4,
    seconds: between(i, 2, 2.9, 3.9),
    y: between(i, 3, 0.1, 0.72),
    size: 0.26 + rand(i, 4) ** 2 * 0.85,
  }))

  return (t) => {
    air(t)
    const [mx, my] = [w * 0.72, h * 0.36 + (1 - easeOut(t / 1.8)) * h * 0.5]
    at(ctx, { x: mx, y: my, alpha: easeOut(t / 1) }, () => stamp(ctx, moon))
    mist.forEach((bank, i) => {
      const drift = (i % 2 ? 1 : -1) * t * 26
      const place = { x: w * (0.12 + i * 0.27) + drift, y: h * (0.5 + (i % 2) * 0.12) }
      at(ctx, { ...place, sx: 1.25, sy: 0.9, alpha: easeOut(t / 1.6) }, () => stamp(ctx, bank))
    })
    for (let i = 0; i < 26; i++) {
      const age = t - rand(i, 6) * 3.4
      const place = {
        x: rand(i, 7) * w + Math.sin(age * 1.6 + i) * 18,
        y: h * 0.95 - age * between(i, 8, 50, 110),
      }
      const size = between(i, 9, 0.4, 1)
      at(ctx, { ...place, sx: size, sy: size, alpha: envelope(age, 3, 0.4, 1.4) }, () =>
        stamp(ctx, ember),
      )
    }
    ctx.fillStyle = hide
    flock.forEach((it, i) => {
      const p = (t - it.delay) / it.seconds
      if (p < 0 || p > 1) return
      // They come from the left, swing up past the moon and leave to the right.
      const x = -60 + p * (w + 120)
      const curve = (q: number) =>
        h * it.y - Math.sin(q * Math.PI) * h * 0.16 + Math.sin(q * 9 + i) * 15
      const slope = (curve(p + 0.01) - curve(p)) / ((w + 120) * 0.01)
      const beat = t * (11 + rand(i, 5) * 5) + i
      const y = curve(p) + Math.sin(beat - 1) * 4 * it.size
      at(ctx, { x, y, rotate: Math.atan(slope) * 0.8, sx: it.size, sy: it.size }, () =>
        bat(ctx, Math.sin(beat)),
      )
    })
  }
}
