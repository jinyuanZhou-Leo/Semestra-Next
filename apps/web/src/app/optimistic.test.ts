import { QueryClient } from '@tanstack/react-query'
import { expect, test } from 'vitest'
import { cacheChange, patchCached, restoreCached } from './optimistic'

type Book = { course: string; gpa: boolean; name?: string }

const books = { queryKey: ['book'] }
const gpa = (course: string, value: boolean) =>
  cacheChange<Book>(books, (book) => (book.course === course ? { ...book, gpa: value } : undefined))

test('a rollback leaves a query that was written again since', async () => {
  const queryClient = new QueryClient()
  queryClient.setQueryData<Book>(['book', 'c1'], { course: 'c1', gpa: true })
  const first = await patchCached(queryClient, [gpa('c1', false)])
  // Another write (a newer change, an answer) after the first change's.
  queryClient.setQueryData<Book>(['book', 'c1'], { course: 'c1', gpa: false, name: 'Renamed' })
  restoreCached(queryClient, first)
  // Kept: the refetch after the change settles brings the server's state.
  expect(queryClient.getQueryData(['book', 'c1'])).toEqual({
    course: 'c1',
    gpa: false,
    name: 'Renamed',
  })
})

test('a rollback puts back what the change wrote when nothing wrote over it', async () => {
  const queryClient = new QueryClient()
  queryClient.setQueryData<Book>(['book', 'c1'], { course: 'c1', gpa: true })
  const snapshot = await patchCached(queryClient, [gpa('c1', false)])
  restoreCached(queryClient, snapshot)
  expect(queryClient.getQueryData(['book', 'c1'])).toEqual({ course: 'c1', gpa: true })
})

test('only the queries a change alters have their fetch cancelled', async () => {
  const queryClient = new QueryClient()
  queryClient.setQueryData<Book>(['book', 'c1'], { course: 'c1', gpa: true })
  // Another course's gradebook, loading for the first time.
  let answer: (book: Book) => void = () => {}
  const loading = queryClient.fetchQuery({
    queryKey: ['book', 'c2'],
    queryFn: () => new Promise<Book>((resolve) => (answer = resolve)),
  })
  await patchCached(queryClient, [gpa('c1', false)])
  answer({ course: 'c2', gpa: true })
  await expect(loading).resolves.toEqual({ course: 'c2', gpa: true })
  expect(queryClient.getQueryData(['book', 'c2'])).toEqual({ course: 'c2', gpa: true })
  expect(queryClient.getQueryData(['book', 'c1'])).toEqual({ course: 'c1', gpa: false })
})

test('a fetch of a changed query on its way cannot overwrite the change', async () => {
  const queryClient = new QueryClient()
  queryClient.setQueryData<Book>(['book', 'c1'], { course: 'c1', gpa: true })
  let answer: (book: Book) => void = () => {}
  void queryClient
    .fetchQuery({
      queryKey: ['book', 'c1'],
      queryFn: () => new Promise<Book>((resolve) => (answer = resolve)),
      staleTime: 0,
    })
    .catch(() => undefined)
  await patchCached(queryClient, [gpa('c1', false)])
  answer({ course: 'c1', gpa: true })
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(queryClient.getQueryData(['book', 'c1'])).toEqual({ course: 'c1', gpa: false })
})
