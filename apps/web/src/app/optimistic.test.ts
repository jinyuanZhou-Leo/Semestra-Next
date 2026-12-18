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

/** Requests of a test, each answered (or refused) when the test says. */
function requests() {
  const sent: Edit[] = []
  const answers: { resolve: () => void; reject: () => void }[] = []
  const mutationFn = (edit: Edit) => {
    sent.push(edit)
    return new Promise<Edit>((resolve, reject) =>
      answers.push({ resolve: () => resolve(edit), reject: () => reject(new Error('refused')) }),
    )
  }
  return { sent, answers, mutationFn }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

type Rows = Record<string, number>
const rows = { queryKey: ['rows'] }

function edits(
  queryClient: QueryClient,
  mutationFn: (edit: Edit) => Promise<Edit>,
  { written = [], refresh = () => {} }: { written?: Edit[]; refresh?: (edit: Edit) => void } = {},
) {
  return new MutationObserver(
    queryClient,
    optimistic(
      queryClient,
      { mutationFn },
      {
        scope: 'rows',
        changes: ({ row, value }) => [cacheChange<Rows>(rows, (r) => ({ ...r, [row]: value }))],
        onSuccess: (edit, _variables, latest) => {
          if (latest) written.push(edit)
        },
        refresh,
      },
    ),
  )
}

test('edits of a scope show at once and go out in the order they were made', async () => {
  const queryClient = new QueryClient()
  queryClient.setQueryData<Rows>(['rows'], { a: 0, b: 0 })
  const { sent, answers, mutationFn } = requests()
  const written: Edit[] = []
  const refreshed: Edit[] = []
  const observer = edits(queryClient, mutationFn, { written, refresh: (e) => refreshed.push(e) })
  const done = [
    observer.mutate({ row: 'a', value: 1 }),
    observer.mutate({ row: 'b', value: 1 }),
    observer.mutate({ row: 'a', value: 2 }),
  ]
  await tick()
  expect(queryClient.getQueryData(['rows'])).toEqual({ a: 2, b: 1 })
  expect(sent).toEqual([{ row: 'a', value: 1 }])
  answers[0]!.resolve()
  await tick()
  answers[1]!.resolve()
  await tick()
  expect(sent).toEqual([
    { row: 'a', value: 1 },
    { row: 'b', value: 1 },
    { row: 'a', value: 2 },
  ])
  // An older answer is not written while a newer change is on its way, nor refetched over it.
  expect(written).toEqual([])
  expect(refreshed).toEqual([])
  answers[2]!.resolve()
  await Promise.all(done)
  expect(written).toEqual([{ row: 'a', value: 2 }])
  // One refetch, after the last.
  expect(refreshed).toEqual([{ row: 'a', value: 2 }])
})

test('one variables object sent twice goes out twice, in order', async () => {
  const queryClient = new QueryClient()
  queryClient.setQueryData<Rows>(['rows'], { a: 0 })
  const { sent, answers, mutationFn } = requests()
  const observer = edits(queryClient, mutationFn)
  const edit = { row: 'a', value: 1 }
  const done = [observer.mutate(edit), observer.mutate(edit)]
  await tick()
  answers[0]!.resolve()
  await tick()
  answers[1]!.resolve()
  await Promise.all(done)
  expect(sent).toEqual([edit, edit])
})

test('a refused change rolls back only what nothing wrote over since', async () => {
  const queryClient = new QueryClient()
  queryClient.setQueryData<Rows>(['rows'], { a: 0 })
  const { answers, mutationFn } = requests()
  const observer = edits(queryClient, mutationFn)
  const first = observer.mutate({ row: 'a', value: 1 }).catch(() => undefined)
  const second = observer.mutate({ row: 'a', value: 2 })
  await tick()
  answers[0]!.reject()
  await first
  // The newer change still shows.
  expect(queryClient.getQueryData(['rows'])).toEqual({ a: 2 })
  await tick()
  answers[1]!.reject()
  await second.catch(() => undefined)
  expect(queryClient.getQueryData(['rows'])).toEqual({ a: 1 })
})

test('a refresh that throws neither rolls the change back nor runs again', async () => {
  const queryClient = new QueryClient()
  queryClient.setQueryData<Rows>(['rows'], { a: 0 })
  const { answers, mutationFn } = requests()
  let runs = 0
  const observer = edits(queryClient, mutationFn, {
    refresh: () => {
      runs += 1
      throw new Error('refresh')
    },
  })
  const unhandled: unknown[] = []
  const onUnhandled = (reason: unknown) => unhandled.push(reason)
  process.on('unhandledRejection', onUnhandled)
  const done = observer.mutate({ row: 'a', value: 1 })
  await tick()
  answers[0]!.resolve()
  await expect(done).resolves.toEqual({ row: 'a', value: 1 })
  await tick()
  process.off('unhandledRejection', onUnhandled)
  expect(runs).toBe(1)
  expect(unhandled).toHaveLength(1)
  expect(queryClient.getQueryData(['rows'])).toEqual({ a: 1 })
})

test('changes of one scope in another client do not wait for each other', async () => {
  const first = new QueryClient()
  const second = new QueryClient()
  const one = requests()
  const other = requests()
  void edits(first, one.mutationFn).mutate({ row: 'a', value: 1 })
  const refreshed: Edit[] = []
  const done = edits(second, other.mutationFn, { refresh: (e) => refreshed.push(e) }).mutate({
    row: 'a',
    value: 2,
  })
  await tick()
  expect(other.sent).toEqual([{ row: 'a', value: 2 }])
  other.answers[0]!.resolve()
  await done
  // The first client's change still on its way does not hold the second's refetch back.
  expect(refreshed).toEqual([{ row: 'a', value: 2 }])
})
