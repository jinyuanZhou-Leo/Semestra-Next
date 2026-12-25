import type { Rectangle, Size } from 'electron'

/** So much of a window has to be on a screen for it to open there again. */
const SEEN = 100

/**
 * Where a window opens: where the user `left` it, as far as that is still on one of the screens
 * (`areas`, without their bars), otherwise in the middle of the screen in use, `here`.
 */
export function windowPlace(
  wanted: Size,
  left: Rectangle | undefined,
  here: Rectangle,
  areas: readonly Rectangle[],
): Rectangle {
  const area = left && areas.find((one) => overlap(left, one) >= SEEN)
  const to = area ?? here
  const width = Math.min((area ? left : wanted).width, to.width)
  const height = Math.min((area ? left : wanted).height, to.height)
  const x = area ? left.x : to.x + Math.round((to.width - width) / 2)
  const y = area ? left.y : to.y + Math.round((to.height - height) / 2)
  return {
    x: Math.max(to.x, Math.min(x, to.x + to.width - width)),
    y: Math.max(to.y, Math.min(y, to.y + to.height - height)),
    width,
    height,
  }
}

/** The shorter side of what two rectangles share. */
function overlap(a: Rectangle, b: Rectangle): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return Math.min(width, height)
}
