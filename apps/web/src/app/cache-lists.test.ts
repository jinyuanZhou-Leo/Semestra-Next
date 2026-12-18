import { QueryClient } from '@tanstack/react-query'
import { expect, test } from 'vitest'
import { putInLists } from './cache-lists'

type Row = { id: string; name: string; updated_at?: string }

const lists = { queryKey: ['rows'] }

test('an answer saved before the cached row does not replace it', () => {
  // Two edits sent together: the second's answer arrived first.
  const queryClient = new QueryClient()
  const newer = { id: 'r1', name: 'Second', updated_at: '2026-12-18T10:00:02Z' }
  queryClient.setQueryData(['rows'], { items: [newer] })
  putInLists<Row>(queryClient, lists, [
    { id: 'r1', name: 'First', updated_at: '2026-12-18T10:00:01Z' },
  ])
  expect(queryClient.getQueryData(['rows'])).toEqual({ items: [newer] })
  const latest = { id: 'r1', name: 'Third', updated_at: '2026-12-18T10:00:03Z' }
  putInLists<Row>(queryClient, lists, [latest])
  expect(queryClient.getQueryData(['rows'])).toEqual({ items: [latest] })
})

test('rows that do not say when they were saved are replaced', () => {
  const queryClient = new QueryClient()
  queryClient.setQueryData(['rows'], { items: [{ id: 'r1', name: 'Old' }] })
  putInLists<Row>(queryClient, lists, [{ id: 'r1', name: 'New' }])
  expect(queryClient.getQueryData(['rows'])).toEqual({ items: [{ id: 'r1', name: 'New' }] })
})
