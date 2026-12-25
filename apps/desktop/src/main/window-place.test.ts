import { expect, test } from 'vitest'
import { windowPlace } from './window-place.ts'

const wanted = { width: 900, height: 700 }
const laptop = { x: 0, y: 38, width: 1512, height: 900 }
const beside = { x: 1512, y: 0, width: 1920, height: 1032 }

test('it opens in the middle of the screen in use, no larger than that', () => {
  expect(windowPlace(wanted, undefined, beside, [laptop, beside])).toEqual({
    x: 2022,
    y: 166,
    ...wanted,
  })
  expect(windowPlace({ width: 2000, height: 2000 }, undefined, laptop, [laptop])).toEqual(laptop)
})

test('it opens where the user left it, on whichever screen that was', () => {
  const left = { x: 1600, y: 100, width: 1000, height: 600 }
  expect(windowPlace(wanted, left, laptop, [laptop, beside])).toEqual(left)
})

test('it is never out of reach: its screen may be gone, or smaller now', () => {
  const left = { x: 1600, y: 100, width: 1000, height: 600 }
  expect(windowPlace(wanted, left, laptop, [laptop])).toEqual({ x: 306, y: 138, ...wanted })
  const low = { x: 1200, y: 700, width: 1000, height: 600 }
  expect(windowPlace(wanted, low, laptop, [laptop])).toEqual({
    x: 512,
    y: 338,
    width: 1000,
    height: 600,
  })
})
