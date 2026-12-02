import { act, renderHook } from '@testing-library/react'
import { expect, test } from 'vitest'
import { usePendingOrder } from './pending-order'

const ids = (items: readonly { id: string }[]) => items.map((item) => item.id)
const list = (...names: string[]) => names.map((id) => ({ id }))

test('shows the dropped order until the save settles, keeping pages that appear meanwhile in place', async () => {
  let release!: () => void
  const saving = { promise: new Promise<void>((r) => (release = r)), resolve: () => release() }
  const { result, rerender } = renderHook(
    ({ items }) => usePendingOrder(items, (item) => item.id),
    { initialProps: { items: list('a', 'b', 'c') } },
  )
  act(() => {
    result.current.reorder(['c', 'a', 'b'], () => saving.promise)
  })
  expect(ids(result.current.shown)).toEqual(['c', 'a', 'b'])

  // A plugin installed while saving lands where the list puts it instead of vanishing.
  rerender({ items: list('a', 'new', 'b', 'c') })
  expect(ids(result.current.shown)).toEqual(['c', 'new', 'a', 'b'])

  await act(async () => {
    saving.resolve()
    await saving.promise
  })
  expect(ids(result.current.shown)).toEqual(['a', 'new', 'b', 'c'])
})
