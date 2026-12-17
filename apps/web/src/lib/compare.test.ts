import { expect, test } from 'vitest'
import { compareNatural } from './compare'

test('numbers sort by size and text in natural order, ignoring case', () => {
  expect([10, 9, 1.5].toSorted(compareNatural)).toEqual([1.5, 9, 10])
  expect(['b', 'A10', 'a2'].toSorted(compareNatural)).toEqual(['a2', 'A10', 'b'])
})
