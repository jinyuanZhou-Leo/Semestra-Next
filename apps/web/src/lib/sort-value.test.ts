import { expect, test } from 'vitest'
import { compareSortValues } from './sort-value'

test('numbers sort by size and text in natural order, ignoring case', () => {
  expect([10, 9, 1.5].toSorted(compareSortValues)).toEqual([1.5, 9, 10])
  expect(['b', 'A10', 'a2'].toSorted(compareSortValues)).toEqual(['a2', 'A10', 'b'])
})
