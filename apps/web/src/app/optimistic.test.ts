import { MutationObserver, QueryClient } from '@tanstack/react-query'
import { expect, test } from 'vitest'
import { cacheChange, optimistic, patchCached, restoreCached } from './optimistic'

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

type Edit = { row: string; value: number }

/** Requests of a test, each answered when the test says. */
function requests() {
  const sent: Edit[] = []
  const answers: (() => void)[] = []
  const mutationFn = (edit: Edit) => {
    sent.push(edit)
    return new Promise<Edit>((resolve) => answers.push(() => resolve(edit)))
  }
  return { sent, answers, mutationFn }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

function edits(
  queryClient: QueryClient,
  mutationFn: (edit: Edit) => Promise<Edit>,
  refreshed: string[],
) {
  return new MutationObserver(
    queryClient,
    optimistic(
      queryClient,
      { mutationFn },
      {
        scope: 'rows',
        key: ({ row }) => row,
        changes: () => [],
        refresh: ({ row }) => refreshed.push(row),
      },
    ),
  )
}

test('edits of different rows go out together, edits of one row one after another', async () => {
  const queryClient = new QueryClient()
  const { sent, answers, mutationFn } = requests()
  const refreshed: string[] = []
  const observer = edits(queryClient, mutationFn, refreshed)
  const done = [
    observer.mutate({ row: 'a', value: 1 }),
    observer.mutate({ row: 'b', value: 1 }),
    observer.mutate({ row: 'a', value: 2 }),
  ]
  await tick()
  // Row b's edit does not wait for row a's.
  expect(sent).toEqual([
    { row: 'a', value: 1 },
    { row: 'b', value: 1 },
  ])
  answers[0]!()
  await tick()
  expect(sent).toEqual([
    { row: 'a', value: 1 },
    { row: 'b', value: 1 },
    { row: 'a', value: 2 },
  ])
  // Nothing refetches while a change of the scope is on its way.
  answers[1]!()
  await tick()
  expect(refreshed).toEqual([])
  answers[2]!()
  await Promise.all(done)
  expect(refreshed.toSorted()).toEqual(['a', 'a', 'b'])
})

test('changes of one scope in another client do not wait for each other', async () => {
  const first = new QueryClient()
  const second = new QueryClient()
  const one = requests()
  const other = requests()
  edits(first, one.mutationFn, []).mutate({ row: 'a', value: 1 })
  const refreshed: string[] = []
  const done = edits(second, other.mutationFn, refreshed).mutate({ row: 'a', value: 2 })
  await tick()
  expect(other.sent).toEqual([{ row: 'a', value: 2 }])
  other.answers[0]!()
  await done
  // The first client's change still on its way does not hold the second's refetch back.
  expect(refreshed).toEqual(['a'])
})
