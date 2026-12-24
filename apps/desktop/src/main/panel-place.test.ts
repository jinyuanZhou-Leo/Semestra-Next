import { expect, test } from 'vitest'
import { panelPlace } from './panel-place.ts'

const panel = { width: 320, height: 400 }

test('it opens at the icon, on the side of the screen the bar is on', () => {
  // macOS: the menu bar at the top.
  const mac = { x: 0, y: 38, width: 1512, height: 900 }
  expect(panelPlace({ x: 1000, y: 0, width: 34, height: 38 }, mac, panel)).toEqual({
    x: 857,
    y: 46,
    ...panel,
  })
  // Windows: the taskbar at the bottom, the icon near the corner, on a second screen.
  const windows = { x: 1920, y: 0, width: 1920, height: 1032 }
  expect(panelPlace({ x: 3700, y: 1040, width: 24, height: 40 }, windows, panel)).toEqual({
    x: 3512,
    y: 624,
    ...panel,
  })
})

test('a page higher than the screen gets a panel as high as fits', () => {
  const area = { x: 0, y: 25, width: 1280, height: 600 }
  const icon = { x: 600, y: 0, width: 30, height: 25 }
  expect(panelPlace(icon, area, { width: 320, height: 2000 })).toMatchObject({ y: 33, height: 584 })
})
