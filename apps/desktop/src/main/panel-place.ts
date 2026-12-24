import type { Rectangle, Size } from 'electron'

/** Between the panel and the edges of the screen, and the bar its icon is in. */
const GAP = 8

/**
 * Where a panel goes that belongs to an icon in the system's bar: centered on the icon as far as
 * the screen allows, against the end of the work area (the screen without the bar) the icon is at.
 */
export function panelPlace(icon: Rectangle, area: Rectangle, wanted: Size): Rectangle {
  const width = Math.min(wanted.width, area.width - 2 * GAP)
  const height = Math.min(wanted.height, area.height - 2 * GAP)
  const [left, right] = [area.x + GAP, area.x + area.width - width - GAP]
  const x = Math.round(icon.x + icon.width / 2 - width / 2)
  const above = icon.y + icon.height / 2 < area.y + area.height / 2
  return {
    x: Math.max(left, Math.min(x, right)),
    y: above ? area.y + GAP : area.y + area.height - height - GAP,
    width,
    height,
  }
}
