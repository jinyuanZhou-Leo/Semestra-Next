/** A palette token (`theme.css`), so every scene follows light and dark. */
export type Token = `subject-${number}`

/** How a token is varied: `l` is added to its lightness, `c` scales its chroma, `a` is its opacity. */
export type Shade = { l?: number; c?: number; a?: number }

export type Sprite = { image: HTMLCanvasElement; w: number; h: number }

/** What a scene draws on: the top of the content area, in CSS pixels. */
export type Stage = {
  ctx: CanvasRenderingContext2D
  w: number
  h: number
  dark: boolean
  color: (token: Token, shade?: Shade) => string
  /** A picture drawn once and stamped every frame; the drawing's origin is its middle. */
  sprite: (w: number, h: number, draw: (g: CanvasRenderingContext2D) => void) => Sprite
}

/** Prepares a scene (its sprites and layout) and returns the drawing of the moment `t` seconds. */
export type Scene = (stage: Stage) => (t: number) => void

/** Sharp on dense screens without drawing more than twice the pixels each way. */
const MAX_SCALE = 2

/** The canvas as a scene's stage, at its present size; null where there is no canvas to draw on. */
export function openStage(canvas: HTMLCanvasElement): Stage | null {
  const ctx = canvas.getContext('2d')
  const { clientWidth: w, clientHeight: h } = canvas
  if (!ctx || !w || !h) return null
  const scale = Math.min(MAX_SCALE, window.devicePixelRatio || 1)
  canvas.width = Math.round(w * scale)
  canvas.height = Math.round(h * scale)
  ctx.setTransform(scale, 0, 0, scale, 0, 0)

  const theme = getComputedStyle(canvas)
  const colors = new Map<string, string>()
  return {
    ctx,
    w,
    h,
    dark: theme.colorScheme.includes('dark'),
    // A canvas can't read variables: the token's value goes in, varied by the browser.
    color: (token, { l = 0, c = 1, a = 1 } = {}) => {
      const key = `${token} ${l} ${c} ${a}`
      let color = colors.get(key)
      if (!color) {
        color = `oklch(from ${theme.getPropertyValue(`--${token}`)} calc(l + ${l}) calc(c * ${c}) h / ${a})`
        colors.set(key, color)
      }
      return color
    },
    sprite: (width, height, draw) => {
      const image = document.createElement('canvas')
      image.width = Math.ceil(width * scale)
      image.height = Math.ceil(height * scale)
      const g = image.getContext('2d')
      if (g) {
        g.setTransform(scale, 0, 0, scale, image.width / 2, image.height / 2)
        draw(g)
      }
      return { image, w: image.width / scale, h: image.height / scale }
    },
  }
}

export const TAU = Math.PI * 2

/** Fixed pseudo-random numbers in 0–1, so a scene looks the same every time. */
export function rand(i: number, salt = 1): number {
  const x = Math.sin(i * 12.9898 + salt * 78.233) * 43758.5453
  return x - Math.floor(x)
}

export function between(i: number, salt: number, from: number, to: number): number {
  return from + rand(i, salt) * (to - from)
}

export const clamp = (x: number) => Math.min(1, Math.max(0, x))
export const easeOut = (x: number) => 1 - (1 - clamp(x)) ** 3
export const easeInOut = (x: number) => {
  const c = clamp(x)
  return c * c * (3 - 2 * c)
}
/** Settles a little past 1 first. */
export const easeBack = (x: number) => {
  const c = clamp(x) - 1
  return 1 + 2.4 * c ** 3 + 1.4 * c ** 2
}

/** Up over `fadeIn` seconds, down over the last `fadeOut` seconds of `life`; 0 outside it. */
export function envelope(t: number, life: number, fadeIn: number, fadeOut: number): number {
  return Math.min(easeInOut(t / fadeIn), easeInOut((life - t) / fadeOut))
}

/** Runs `draw` with its own transform and opacity. */
export function at(
  ctx: CanvasRenderingContext2D,
  place: { x: number; y: number; rotate?: number; sx?: number; sy?: number; alpha?: number },
  draw: () => void,
) {
  const { x, y, rotate = 0, sx = 1, sy = 1, alpha = 1 } = place
  if (alpha <= 0) return
  ctx.save()
  ctx.translate(x, y)
  if (rotate) ctx.rotate(rotate)
  if (sx !== 1 || sy !== 1) ctx.scale(sx, sy)
  ctx.globalAlpha *= Math.min(1, alpha)
  draw()
  ctx.restore()
}

export function stamp(ctx: CanvasRenderingContext2D, { image, w, h }: Sprite) {
  ctx.drawImage(image, -w / 2, -h / 2, w, h)
}

/** A round light that fades out to its edge. */
export function glow(
  stage: Stage,
  token: Token,
  size: number,
  { a = 1, ...shade }: Shade = {},
): Sprite {
  return stage.sprite(size, size, (g) => {
    const r = size / 2
    const fill = g.createRadialGradient(0, 0, 0, 0, 0, r)
    for (const [stop, part] of [
      [0, 1],
      [0.25, 0.62],
      [0.5, 0.26],
      [0.75, 0.07],
      [1, 0],
    ] as const) {
      fill.addColorStop(stop, stage.color(token, { ...shade, a: a * part }))
    }
    g.fillStyle = fill
    g.fillRect(-r, -r, size, size)
  })
}

/** The air of the day: three wide lights in its colors, drifting slowly behind the scene. */
export function wash(stage: Stage, tokens: readonly [Token, Token, Token], strength = 1) {
  const { ctx, w, h, dark } = stage
  const lights = tokens.map((token) =>
    glow(stage, token, 256, { a: (dark ? 0.34 : 0.3) * strength }),
  )
  return (t: number) => {
    lights.forEach((light, i) => {
      const x = w * (0.08 + i * 0.42) + Math.sin(t * 0.5 + i * 2.1) * w * 0.07
      const y = h * (i === 1 ? -0.16 : -0.08) + Math.cos(t * 0.4 + i) * h * 0.06
      at(ctx, { x, y, sx: (w * 1.05) / 256, sy: (h * 1.7) / 256 }, () => stamp(ctx, light))
    })
  }
}

/** Something light coming down: where it is `t` seconds after it was let go. */
export function falling(i: number, t: number, stage: Stage, seconds: number) {
  const p = t / seconds
  return {
    x:
      rand(i, 21) * stage.w * 1.1 -
      stage.w * 0.05 +
      Math.sin(t * between(i, 22, 0.9, 1.7) + i) * 26 +
      p * between(i, 23, -50, 70),
    y: -30 + p * (stage.h + 60),
    rotate: i + t * between(i, 24, -1.5, 1.5),
    /** Turning over in the air: its width as seen from the front. */
    turn: Math.cos(t * between(i, 25, 1.6, 3.4) + i * 1.7),
    alpha: envelope(t, seconds, 0.35, 1.2),
  }
}

/** A narrow shape from a point, for petals and leaves. */
export function petal(g: CanvasRenderingContext2D, length: number, width: number) {
  g.beginPath()
  g.moveTo(0, 0)
  g.bezierCurveTo(width, -length * 0.25, width * 0.9, -length * 0.9, 0, -length)
  g.bezierCurveTo(-width * 0.9, -length * 0.9, -width, -length * 0.25, 0, 0)
}
