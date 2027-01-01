import type { DuplicateCheckInputBody, FolderOut, ItemOut } from '@semestra/api-client'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  filesItemListPinnedOptions,
  filesItemSearchOptions,
} from '@semestra/api-client/react-query'
import { useQuery } from '@tanstack/react-query'
import { Blob as NodeBlob, File as NodeFile } from 'node:buffer'
import { delay, http, HttpResponse } from 'msw'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  onTestFinished,
  test,
  vi,
} from 'vitest'
import type { Scope } from '@/app/extensions'
import { API, renderWithRouter, server } from '@/test-utils'
import { countRenders, whenIdle } from '@/test-render-count'
import { searchTerms, snippetParts, textRanges } from './highlight'
import { PreviewDialog } from './components/PreviewDialog'
import { useCitationOpen } from './citation-open'
import { DocumentText } from './components/DocumentText'
import { type Target, canMoveInto, canMoveIntoNewFolder, folderTree } from './folders'
import { academicsHandlers, course, defaultWorld } from '@/modules/academics/test-data'
import { UploadsHost } from './components/UploadsHost'
import CourseFilesMobile from './mobile/CourseFilesMobile'
import CourseFilesPage from './pages/CourseFilesPage'
import TermFilesPage from './pages/TermFilesPage'
import { pageTarget } from './page-target'
import { Toaster } from '@/ui/sonner'
import { planUpload } from './upload'
import { uploads as underWay } from './uploads'
import { LocaleProvider, useLocale } from '@/app/locale'
import { COALESCE_MS, connectRealtime } from '@/app/realtime'
import { FakeEventSource } from '@/test-event-source'
import files from './manifest'
import lms from '@/modules/lms/manifest'

// pdf.js does not run in jsdom; the viewer's page is enough to check where it opens.
vi.mock('react-pdf', () => ({
  pdfjs: { GlobalWorkerOptions: {} },
  // A file whose id starts with "offline" cannot be read (its platform is unreachable).
  Document: ({
    children,
    file,
    onLoadSuccess,
    onLoadError,
    error,
  }: {
    children: ReactNode
    error?: ReactNode
    file: string
    onLoadSuccess: (doc: unknown) => void
    onLoadError?: (error?: Error) => void
  }) => {
    // Like react-pdf, it reports once per file, not again when the callbacks change.
    const report = useRef({ onLoadSuccess, onLoadError })
    // Like react-pdf, a file that fails shows `error` in place of the pages.
    const [failed, setFailed] = useState(false)
    useEffect(() => {
      if (file.includes('/files/offline')) {
        report.current.onLoadError?.()
        return
      }
      // A file whose id starts with "broken" was read but is not a PDF pdf.js can open.
      if (file.includes('/files/broken')) {
        report.current.onLoadError?.(
          Object.assign(new Error('bad'), { name: 'InvalidPDFException' }),
        )
        setFailed(true)
        return
      }
      // Bookmarks: a chapter on page 1 with a section on page 3 (by name), unless the id says
      // "nobookmarks".
      const bookmarks = file.includes('/files/nobookmarks')
        ? null
        : [
            {
              title: 'Week 1',
              dest: [{ num: 1, gen: 0 }],
              items: [{ title: 'Signals', dest: 'signals', items: [] }],
            },
          ]
      report.current.onLoadSuccess({
        numPages: 9,
        // "badbookmarks": the bookmarks can't be read at all.
        getOutline: async () => {
          if (file.includes('/files/badbookmarks')) throw new Error('bad outline')
          return bookmarks
        },
        getDestination: async () => [{ num: 3, gen: 0 }],
        getPageIndex: async (ref: { num: number }) => ref.num - 1,
        getPage: async (page: number) => ({
          getViewport: () => ({ width: 210, height: 297 }),
          // The midterm comes up twice on page 3 and once on page 7.
          getTextContent: async () => ({
            items: [
              { str: `PDF page ${page}`, hasEOL: true },
              ...(page === 3
                ? [{ str: 'The midterm is worth 30%; midterm review', hasEOL: false }]
                : []),
              ...(page === 7 ? [{ str: 'Midterm grades', hasEOL: false }] : []),
            ],
          }),
        }),
      })
    }, [file])
    return <div>{failed ? error : children}</div>
  },
  Thumbnail: ({ pageNumber }: { pageNumber: number }) => <span>thumbnail {pageNumber}</span>,
  Page: ({ pageNumber, onRenderSuccess }: { pageNumber: number; onRenderSuccess?: () => void }) => {
    // Drawn as soon as it is shown.
    useEffect(() => onRenderSuccess?.(), [onRenderSuccess])
    return (
      <p>
        PDF page {pageNumber}{' '}
        <a href={`https://example.com/notes/${pageNumber}`}>notes {pageNumber}</a>
      </p>
    )
  },
}))

beforeAll(async () => {
  // fetch is Node's (undici), which cannot send jsdom's FormData, Blob and File on Node 26;
  // these tests use Node's own, as a browser would use its own.
  const nativeFormData = (
    await new Response('a=1', {
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    }).formData()
  ).constructor
  vi.stubGlobal('FormData', nativeFormData)
  vi.stubGlobal('Blob', NodeBlob)
  vi.stubGlobal('File', NodeFile)
})
afterAll(() => {
  vi.unstubAllGlobals()
})

const scope: Scope = { kind: 'course', programId: 'p1', courseId: 'c1' }

function item(overrides: Partial<ItemOut> = {}): ItemOut {
  return {
    id: 'i1',
    course_id: 'c1',
    folder_id: null,
    kind: 'file',
    display_name: 'syllabus.pdf',
    original_name: 'syllabus.pdf',
    mime_type: 'application/pdf',
    size_bytes: 2048,
    sha256: 'aa',
    stored: true,
    follows_source: false,
    local_copy: null,
    url: null,
    pinned: false,
    source_kind: null,
    doc_status: 'ready',
    doc_error_code: null,
    page_count: 9,
    ocr_skipped_pages: 0,
    ocr_paused: false,
    job_id: null,
    source_name: null,
    unseen: false,
    created_at: '2026-01-10T12:00:00Z',
    updated_at: '2026-01-10T12:00:00Z',
    modified_at: '2026-01-10T12:00:00Z',
    ...overrides,
  }
}

const CORS = {
  'Access-Control-Allow-Origin': window.location.origin,
  'Access-Control-Allow-Credentials': 'true',
  'Access-Control-Allow-Headers': '*',
}

let items: ItemOut[] = []
let uploads: string[] = []
let prefs: { key: string; body: unknown }[] = []
let searches: unknown[] = []

beforeEach(() => {
  items = [
    item(),
    item({
      id: 'l1',
      kind: 'link',
      display_name: 'Piazza',
      original_name: null,
      mime_type: null,
      size_bytes: 0,
      sha256: null,
      url: 'https://piazza.com/class/aps105',
      doc_status: 'none',
    }),
  ]
  uploads = []
  prefs = []
  searches = []
  server.use(
    http.get(`${API}/ai/status`, () => HttpResponse.json({ items: [] })),
    http.post(`${API}/me/ui-state\\:get`, () => HttpResponse.json({ items: {} })),
    http.get(`${API}/courses/c1/files\\:organize`, () =>
      HttpResponse.json({ job: null, plan: null }),
    ),
    http.put(`${API}/me/ui-state/:key`, async ({ request, params }) => {
      prefs.push({ key: String(params.key), body: await request.json() })
      return HttpResponse.json({ ok: true })
    }),
    http.get(`${API}/courses/c1/files`, () =>
      HttpResponse.json({ folders: [], items, next_cursor: null }),
    ),
    http.get(`${API}/files/:id`, ({ params }) =>
      HttpResponse.json(items.find((i) => i.id === params.id)),
    ),
    http.get(`${API}/files-usage`, () =>
      HttpResponse.json({
        used_bytes: 2048,
        files_bytes: 2048,
        quota_bytes: 52_428_800,
        max_upload_bytes: 26_214_400,
        vector_files: 0,
      }),
    ),
    // Uploads go through XHR for their progress: a cross-origin preflight in tests.
    http.options(
      `${API}/courses/c1/files`,
      () => new HttpResponse(null, { status: 204, headers: CORS }),
    ),
    http.post(`${API}/courses/c1/files`, async ({ request }) => {
      uploads.push(await request.text())
      return HttpResponse.json(
        { items: [item({ id: 'new', display_name: 'notes.txt' })] },
        { headers: CORS },
      )
    }),
    // The server's rule, as far as these tests need it: a name already there or on its way.
    http.post(`${API}/courses/c1/files\\:check-duplicates`, async ({ request }) => {
      const { files, pending = [] } = (await request.json()) as DuplicateCheckInputBody
      const names = new Set(
        [...items, ...pending].map((f) => ('name' in f ? f.name : f.display_name)),
      )
      return HttpResponse.json({
        duplicates: files.flatMap((f, i) => (names.has(f.name) ? [i] : [])),
      })
    }),
    http.get(`${API}/files/:id/outline`, ({ params }) =>
      HttpResponse.json({
        item_id: params.id,
        display_name: 'syllabus.pdf',
        page_count: 9,
        entries: [
          { level: 1, title: 'Welcome', page: 1 },
          { level: 2, title: 'Schedule', page: 5 },
        ],
      }),
    ),
    http.get(`${API}/files/:id/document`, ({ params }) =>
      HttpResponse.json({
        item_id: params.id,
        display_name: 'syllabus.pdf',
        page_count: 9,
        pages: [
          {
            page_no: 1,
            markdown: 'Read from page one',
            ocr_used: false,
            latex: false,
            citation_id: 'x',
          },
        ],
        next_page: null,
        citations: [],
      }),
    ),
    http.post(`${API}/programs/p1/files\\:search`, async ({ request }) => {
      searches.push(await request.json())
      return HttpResponse.json({
        results: [
          {
            item_id: 'i1',
            display_name: 'syllabus.pdf',
            course_id: 'c1',
            page_from: 3,
            page_to: 3,
            heading_path: ['Grading'],
            snippet: 'The <mark>midterm</mark> is worth 30%',
            score: 0.03,
            citation_id: 'i1:p3-3',
          },
        ],
        pending_items: [],
        mode_used: 'keyword',
      })
    }),
  )
})

// The uploads belong to the account, not to what is on screen.
afterEach(() => underWay.reset())

/** The page with what the signed-in app shows around it. */
const mount = () =>
  renderWithRouter(
    <>
      <CourseFilesPage scope={scope} />
      <UploadsHost />
    </>,
  )

test('files dropped anywhere on the page are uploaded to the course', async () => {
  mount()
  expect(await screen.findByRole('button', { name: 'syllabus.pdf' })).toBeInTheDocument()
  const file = new File(['hello'], 'notes.txt', { type: 'text/plain' })
  const dataTransfer = { types: ['Files'], files: [file] }

  fireEvent.dragEnter(window, { dataTransfer })
  expect(await screen.findByText('Drop files into All files')).toBeInTheDocument()
  fireEvent.drop(window, { dataTransfer })

  await waitFor(() => expect(uploads).toHaveLength(1))
  // jsdom's XMLHttpRequest does not encode FormData, so the panel row stands for the body.
  expect(screen.getByText('notes.txt')).toBeInTheDocument()
  expect(screen.queryByText('Drop files into All files')).not.toBeInTheDocument()
  expect(await screen.findByText('Uploads finished')).toBeInTheDocument()
})

/** Drops files on the page, as the window's drop zone takes them. */
function dropFiles(picked: File[]) {
  const dataTransfer = { types: ['Files'], files: picked }
  fireEvent.dragEnter(window, { dataTransfer })
  fireEvent.drop(window, { dataTransfer })
}

const uploadsPanel = () => screen.getByRole('region', { name: 'Uploads' })

test('dropped files show in the uploads panel while the duplicate check is on its way', async () => {
  let answer = () => {}
  server.use(
    http.post(`${API}/courses/c1/files\\:check-duplicates`, async () => {
      await new Promise<void>((resolve) => (answer = resolve))
      return HttpResponse.json({ duplicates: [] })
    }),
  )
  mount()
  expect(await screen.findByRole('button', { name: 'syllabus.pdf' })).toBeInTheDocument()
  dropFiles([new File(['hello'], 'notes.txt'), new File(['bye'], 'more.txt')])

  expect(await within(uploadsPanel()).findByText('notes.txt')).toBeInTheDocument()
  expect(within(uploadsPanel()).getByText('more.txt')).toBeInTheDocument()
  expect(uploads).toHaveLength(0)
  answer()
  expect(await screen.findByText('Uploads finished')).toBeInTheDocument()
  expect(uploads).toHaveLength(2)
})

test('only a file the size of one already there is hashed for the duplicate check', async () => {
  const checked: DuplicateCheckInputBody[] = []
  server.use(
    http.post(`${API}/courses/c1/files\\:check-duplicates`, async ({ request }) => {
      checked.push((await request.json()) as DuplicateCheckInputBody)
      return HttpResponse.json({ duplicates: [] })
    }),
  )
  mount()
  expect(await screen.findByRole('button', { name: 'syllabus.pdf' })).toBeInTheDocument()
  // syllabus.pdf is 2048 bytes: a file of that size may be it under another name.
  dropFiles([new File([new Uint8Array(2048)], 'copy.pdf'), new File(['hello'], 'notes.txt')])

  await waitFor(() => expect(checked).toHaveLength(1))
  const sent = checked[0]!.files
  const copy = sent.find((f) => f.name === 'copy.pdf')
  const notes = sent.find((f) => f.name === 'notes.txt')
  expect(copy).toMatchObject({ name: 'copy.pdf', size: 2048 })
  expect(copy!.sha256).toMatch(/^[0-9a-f]{64}$/)
  expect(notes).toMatchObject({ name: 'notes.txt', size: 5, sha256: null })
  expect(await screen.findByText('Uploads finished')).toBeInTheDocument()
})

test('files upload three at a time, and a failed one can be tried again', async () => {
  const waiting: (() => void)[] = []
  let inFlight = 0
  let most = 0
  let answered = 0
  server.use(
    http.post(`${API}/courses/c1/files`, async () => {
      inFlight += 1
      most = Math.max(most, inFlight)
      await new Promise<void>((resolve) => waiting.push(resolve))
      inFlight -= 1
      answered += 1
      if (answered === 2) {
        return HttpResponse.json(
          { error: { code: 'common.internal', params: {}, request_id: 'r' } },
          { status: 500, headers: CORS },
        )
      }
      return HttpResponse.json(
        { items: [item({ id: `new${answered}`, display_name: `notes ${answered}.txt` })] },
        { headers: CORS },
      )
    }),
  )
  const user = userEvent.setup()
  mount()
  expect(await screen.findByRole('button', { name: 'syllabus.pdf' })).toBeInTheDocument()
  dropFiles([1, 2, 3, 4, 5].map((n) => new File([`file ${n}`], `notes ${n}.txt`)))

  await waitFor(() => expect(waiting).toHaveLength(3))
  for (let released = 0; released < 5; released++) {
    await waitFor(() => expect(waiting.length).toBeGreaterThan(0))
    waiting.shift()!()
  }
  // The panel's title does not say finished while a file is missing.
  expect(await screen.findByRole('heading', { name: 'Upload failed' })).toBeInTheDocument()
  expect(most).toBe(3)
  const panel = uploadsPanel()
  expect(within(panel).getAllByLabelText('Uploaded')).toHaveLength(4)
  expect(within(panel).getAllByLabelText('Upload failed')).toHaveLength(1)

  await user.click(within(panel).getByRole('button', { name: 'Retry' }))
  await waitFor(() => expect(waiting).toHaveLength(1))
  waiting.shift()!()
  await waitFor(() => expect(within(panel).getAllByLabelText('Uploaded')).toHaveLength(5))
  expect(within(panel).queryByLabelText('Upload failed')).not.toBeInTheDocument()
})

test('a failed upload tried again is checked for duplicates again', async () => {
  let checks = 0
  let uploadsTried = 0
  server.use(
    // The first attempt was stored, but its answer was lost: the second check finds it.
    http.post(`${API}/courses/c1/files\\:check-duplicates`, () => {
      checks += 1
      return HttpResponse.json({ duplicates: checks === 1 ? [] : [0] })
    }),
    http.post(`${API}/courses/c1/files`, () => {
      uploadsTried += 1
      return HttpResponse.json(
        { error: { code: 'common.internal', params: {}, request_id: 'r' } },
        { status: 500, headers: CORS },
      )
    }),
  )
  const user = userEvent.setup()
  mount()
  expect(await screen.findByRole('button', { name: 'syllabus.pdf' })).toBeInTheDocument()
  dropFiles([new File(['hello'], 'notes.txt')])
  const panel = uploadsPanel()
  expect(await within(panel).findByLabelText('Upload failed')).toBeInTheDocument()

  await user.click(within(panel).getByRole('button', { name: 'Retry' }))
  expect(await screen.findByText('Some files already exist')).toBeInTheDocument()
  expect(checks).toBe(2)
  await user.click(screen.getByRole('button', { name: 'Skip these' }))
  await waitFor(() => expect(within(panel).queryByText('notes.txt')).not.toBeInTheDocument())
  expect(uploadsTried).toBe(1)
})

/** The files page in the signed-in app, with a button that leaves it. */
function LeavablePage() {
  const [left, setLeft] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setLeft(!left)}>
        {left ? 'Back to files' : 'Leave'}
      </button>
      {left ? null : <CourseFilesPage scope={scope} />}
      <UploadsHost />
    </>
  )
}

test('leaving the page during the duplicate check still asks and uploads', async () => {
  let answer = () => {}
  server.use(
    http.post(`${API}/courses/c1/files\\:check-duplicates`, async () => {
      await new Promise<void>((resolve) => (answer = resolve))
      return HttpResponse.json({ duplicates: [0] })
    }),
  )
  const user = userEvent.setup()
  renderWithRouter(<LeavablePage />)
  expect(await screen.findByRole('button', { name: 'syllabus.pdf' })).toBeInTheDocument()
  dropFiles([new File(['one'], 'syllabus.pdf'), new File(['two'], 'notes.txt')])
  await screen.findByRole('region', { name: 'Uploads' })
  await user.click(screen.getByRole('button', { name: 'Leave' }))
  // Closing the tab now would drop the files: the browser asks first.
  const closing = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(closing)
  expect(closing.defaultPrevented).toBe(true)
  answer()
  expect(await screen.findByText('Some files already exist')).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Skip these' }))
  await waitFor(() => expect(uploads).toHaveLength(1))
  // All went through and the files are not on screen: nothing is left to close.
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Uploads' })).toBeNull())
})

test('an upload that fails after leaving the page says so there, and can be tried again', async () => {
  let fail = () => {}
  server.use(
    http.post(
      `${API}/courses/c1/files`,
      async () => {
        await new Promise<void>((resolve) => (fail = resolve))
        return HttpResponse.json(
          { error: { code: 'common.internal', params: {}, request_id: 'r' } },
          { status: 500, headers: CORS },
        )
      },
      { once: true },
    ),
  )
  const user = userEvent.setup()
  renderWithRouter(<LeavablePage />)
  expect(await screen.findByRole('button', { name: 'syllabus.pdf' })).toBeInTheDocument()
  dropFiles([new File(['hello'], 'notes.txt')])
  const panel = await screen.findByRole('region', { name: 'Uploads' })
  await waitFor(() => expect(within(panel).getByText('Uploading 0 of 1')).toBeInTheDocument())
  await user.click(screen.getByRole('button', { name: 'Leave' }))
  await act(async () => fail())
  expect(await within(panel).findByLabelText('Upload failed')).toBeInTheDocument()
  await user.click(within(panel).getByRole('button', { name: 'Retry' }))
  await waitFor(() => expect(uploads).toHaveLength(1))
})

test('the whole app mounting again keeps what is still to be uploaded', async () => {
  let answer = () => {}
  server.use(
    http.post(`${API}/courses/c1/files\\:check-duplicates`, async () => {
      await new Promise<void>((resolve) => (answer = resolve))
      return HttpResponse.json({ duplicates: [] })
    }),
  )
  function App() {
    const { refreshFormats } = useLocale()
    return (
      <>
        <button type="button" onClick={refreshFormats}>
          Change the clock
        </button>
        <CourseFilesPage scope={scope} />
        <UploadsHost />
      </>
    )
  }
  const user = userEvent.setup()
  renderWithRouter(
    <LocaleProvider>
      <App />
    </LocaleProvider>,
  )
  expect(await screen.findByRole('button', { name: 'syllabus.pdf' })).toBeInTheDocument()
  dropFiles([new File(['hello'], 'notes.txt')])
  const before = await screen.findByRole('region', { name: 'Uploads' })
  await user.click(screen.getByRole('button', { name: 'Change the clock' }))
  expect(await screen.findByRole('region', { name: 'Uploads' })).not.toBe(before)
  answer()
  await waitFor(() => expect(uploads).toHaveLength(1))
})

test('"Upload anyway" on one batch does not skip the duplicates of the next one waiting', async () => {
  let checkedBatches = 0
  server.use(
    http.post(`${API}/courses/c1/files\\:check-duplicates`, () => {
      checkedBatches += 1
      return HttpResponse.json({ duplicates: [0] })
    }),
  )
  const user = userEvent.setup()
  mount()
  expect(await screen.findByRole('button', { name: 'syllabus.pdf' })).toBeInTheDocument()
  dropFiles([new File(['one'], 'syllabus.pdf')])
  const first = await screen.findByRole('alertdialog', { name: 'Some files already exist' })
  dropFiles([new File(['two'], 'syllabus.pdf')])
  // Both batches are waiting for the question; the second is shown after the first is answered.
  await waitFor(() => expect(checkedBatches).toBe(2))
  await user.click(within(first).getByRole('button', { name: 'Upload anyway' }))
  await waitFor(() => expect(uploads).toHaveLength(1))

  const second = await screen.findByRole('alertdialog', { name: 'Some files already exist' })
  await user.click(within(second).getByRole('button', { name: 'Upload anyway' }))
  await waitFor(() => expect(uploads).toHaveLength(2))
})

test('the modified column lists the most recent files first, then the oldest', async () => {
  items = [
    item({ id: 'a', display_name: 'old.pdf', modified_at: '2026-01-01T12:00:00Z' }),
    item({ id: 'b', display_name: 'new.pdf', modified_at: '2026-03-01T12:00:00Z' }),
    item({ id: 'c', display_name: 'mid.pdf', modified_at: '2026-02-01T12:00:00Z' }),
  ]
  mount()
  await screen.findByRole('button', { name: 'old.pdf' })
  const order = () =>
    screen
      .getAllByRole('button', { name: /^(old|mid|new)\.pdf$/ })
      .map((cell) => cell.textContent)
      .filter(Boolean)
  await userEvent.click(screen.getByRole('button', { name: 'Modified' }))
  expect(order()).toEqual(['new.pdf', 'mid.pdf', 'old.pdf'])
  await userEvent.click(screen.getByRole('button', { name: 'Modified' }))
  expect(order()).toEqual(['old.pdf', 'mid.pdf', 'new.pdf'])
})

test('uploading many files fetches the list once, and each file shows as soon as it is in', async () => {
  const fetches = { list: 0, usage: 0 }
  // Each upload waits until the test lets it end.
  const waiting: (() => void)[] = []
  let sent = 0
  server.use(
    http.get(`${API}/courses/c1/files`, () => {
      fetches.list += 1
      return HttpResponse.json({ folders: [], items, next_cursor: null })
    }),
    http.get(`${API}/files-usage`, () => {
      fetches.usage += 1
      return HttpResponse.json({
        used_bytes: 0,
        files_bytes: 0,
        quota_bytes: 52_428_800,
        max_upload_bytes: 26_214_400,
        vector_files: 0,
      })
    }),
    // Each upload's event comes before its answer, naming the request (`origin`), as the API's;
    // the uploads run side by side and end one after another, so each file's event is dealt
    // with while the later ones are on their way.
    http.post(`${API}/courses/c1/files`, async ({ request }) => {
      await new Promise<void>((resolve) => waiting.push(resolve))
      sent += 1
      const added = item({ id: `new${sent}`, display_name: `notes ${sent}.txt` })
      items = [...items, added]
      FakeEventSource.last().emit({
        type: 'files.item.created',
        data: { item_ids: [added.id], course_id: 'c1', sourced: false },
        origin: request.headers.get('X-Request-ID') ?? undefined,
      })
      return HttpResponse.json({ items: [added] }, { headers: CORS })
    }),
  )
  const { queryClient } = mount()
  const stop = connectRealtime(queryClient, { modules: [files, lms] }, '/stream')
  expect(await screen.findByRole('button', { name: 'syllabus.pdf' })).toBeInTheDocument()
  await waitFor(() => expect(fetches).toEqual({ list: 1, usage: 1 }))
  const picked = [1, 2, 3].map((n) => new File(['hello'], `notes ${n}.txt`))
  fireEvent.drop(window, { dataTransfer: { types: ['Files'], files: picked } })

  await waitFor(() => expect(waiting).toHaveLength(3))
  for (const n of [1, 2]) {
    waiting.shift()!()
    // From the upload's answer; its event, dealt with while the others are still on their way,
    // fetches nothing.
    expect(await screen.findByRole('button', { name: `notes ${n}.txt` })).toBeInTheDocument()
    await act(() => new Promise((resolve) => setTimeout(resolve, COALESCE_MS * 2)))
    expect(fetches.list).toBe(1)
  }
  waiting.shift()!()
  expect(await screen.findByText('Uploads finished')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'notes 3.txt' })).toBeInTheDocument()
  // Once more when the batch is done, for what the answers did not have (the storage used).
  await waitFor(() => expect(fetches).toEqual({ list: 2, usage: 2 }))
  await act(() => new Promise((resolve) => setTimeout(resolve, COALESCE_MS * 2)))
  expect(fetches).toEqual({ list: 2, usage: 2 })
  stop()
})

test('pinning and renaming a file change its row in place, with no other request, echo included', async () => {
  let saved = item()
  server.use(
    // As the API: the change's event, naming the request (`origin`) and what changed, comes
    // before its answer.
    http.patch(`${API}/files/i1`, async ({ request }) => {
      const body = (await request.json()) as Partial<ItemOut>
      saved = { ...saved, ...body, updated_at: '2026-01-11T12:00:00Z' }
      FakeEventSource.last().emit({
        type: 'files.item.updated',
        data: { item_id: 'i1', course_id: 'c1', sourced: false, fields: Object.keys(body) },
        origin: request.headers.get('X-Request-ID') ?? undefined,
      })
      return HttpResponse.json(saved)
    }),
  )
  const { queryClient } = mount()
  const stop = connectRealtime(queryClient, { modules: [files, lms] }, '/stream')
  const user = userEvent.setup()
  expect(await screen.findByRole('button', { name: 'syllabus.pdf' })).toBeInTheDocument()
  await waitFor(() => expect(queryClient.isFetching()).toBe(0))
  const sent: string[] = []
  const listen = ({ request }: { request: Request }) => {
    sent.push(`${request.method} ${decodeURIComponent(new URL(request.url).pathname)}`)
  }
  server.events.on('request:start', listen)
  const settled = () => act(() => new Promise((resolve) => setTimeout(resolve, COALESCE_MS * 2)))
  try {
    const row = () => screen.getByRole('row', { name: /syllabus\.pdf|outline\.pdf/ })
    await user.click(within(row()).getByRole('button', { name: 'Pin to top' }))
    expect(await within(row()).findByRole('button', { name: 'Unpin' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await settled()
    expect(sent).toEqual(['PATCH /files/i1'])

    await user.click(screen.getByRole('button', { name: 'Actions for syllabus.pdf' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Rename' }))
    const name = await screen.findByRole('textbox', { name: 'Name' })
    await user.clear(name)
    await user.type(name, 'outline.pdf{Enter}')
    expect(await screen.findByRole('button', { name: 'outline.pdf' })).toBeInTheDocument()
    await settled()
  } finally {
    server.events.removeListener('request:start', listen)
    stop()
  }
  // A rename may change what an organizing plan shows: that is organizing's own rule.
  expect(sent.filter((request) => !request.endsWith(':organize'))).toEqual([
    'PATCH /files/i1',
    'PATCH /files/i1',
  ])
})

/** The Program's pinned files, as a page listing them reads them. */
function PinnedFiles() {
  const pinned = useQuery(filesItemListPinnedOptions({ path: { program_id: 'p1' } })).data
  return (
    <ul aria-label="Pinned files">
      {pinned?.items.map((file) => (
        <li key={file.id}>{file.display_name}</li>
      ))}
    </ul>
  )
}

test('a file pinned or unpinned shows in the pinned files with no event from the server', async () => {
  let saved = item()
  server.use(
    // No `files.item.updated` arrives (the live connection lags, or is reconnecting).
    http.patch(`${API}/files/i1`, async ({ request }) => {
      saved = { ...saved, ...((await request.json()) as Partial<ItemOut>) }
      return HttpResponse.json(saved)
    }),
    http.get(`${API}/programs/p1/pinned-files`, () =>
      HttpResponse.json({ items: saved.pinned ? [saved] : [] }),
    ),
  )
  renderWithRouter(
    <>
      <CourseFilesPage scope={scope} />
      <UploadsHost />
      <PinnedFiles />
    </>,
  )
  const user = userEvent.setup()
  const pinned = await screen.findByRole('list', { name: 'Pinned files' })
  const row = await screen.findByRole('row', { name: /syllabus\.pdf/ })
  await user.click(within(row).getByRole('button', { name: 'Pin to top' }))
  expect(await within(pinned).findByText('syllabus.pdf')).toBeInTheDocument()
  await user.click(await within(row).findByRole('button', { name: 'Unpin' }))
  await waitFor(() => expect(within(pinned).queryByText('syllabus.pdf')).toBeNull())
})

/** The Program's file search for "syl", as a search box reads it. */
function SearchResults() {
  const found = useQuery(
    filesItemSearchOptions({ path: { program_id: 'p1' }, query: { query: 'syl' } }),
  ).data
  return (
    <ul aria-label="Search results">
      {found?.items.map((file) => (
        <li key={file.id}>{file.display_name}</li>
      ))}
    </ul>
  )
}

test('a renamed file shows its new name in search, and organizing reads its plan again, with no event from the server', async () => {
  let name = 'syllabus.pdf'
  let plans = 0
  server.use(
    // No `files.item.updated` arrives (the live connection lags, or is reconnecting).
    http.patch(`${API}/files/i1`, async ({ request }) => {
      name = ((await request.json()) as { display_name: string }).display_name
      return HttpResponse.json(item({ display_name: name }))
    }),
    http.get(`${API}/programs/p1/file-names`, () =>
      HttpResponse.json({
        items: [
          {
            id: 'i1',
            course_id: 'c1',
            folder_id: null,
            display_name: name,
            mime_type: 'application/pdf',
            updated_at: '2026-01-10T12:00:00Z',
          },
        ],
      }),
    ),
    // A plan under way names the files it would move.
    http.get(`${API}/courses/c1/files\\:organize`, () => {
      plans += 1
      return HttpResponse.json({ job: null, plan: { moves: [], left: 1 } })
    }),
  )
  renderWithRouter(
    <>
      <CourseFilesPage scope={scope} />
      <UploadsHost />
      <SearchResults />
    </>,
  )
  const user = userEvent.setup()
  const results = await screen.findByRole('list', { name: 'Search results' })
  expect(await within(results).findByText('syllabus.pdf')).toBeInTheDocument()
  await waitFor(() => expect(plans).toBeGreaterThan(0))
  const before = plans
  await user.click(await screen.findByRole('button', { name: 'Actions for syllabus.pdf' }))
  await user.click(await screen.findByRole('menuitem', { name: 'Rename' }))
  const field = await screen.findByRole('textbox', { name: 'Name' })
  await user.clear(field)
  await user.type(field, 'outline.pdf{Enter}')
  expect(await within(results).findByText('outline.pdf')).toBeInTheDocument()
  await waitFor(() => expect(plans).toBe(before + 1))
})

test('files dropped on a folder go into it, once', async () => {
  server.use(
    http.get(`${API}/courses/c1/files`, () =>
      HttpResponse.json({
        folders: [
          {
            id: 'f1',
            course_id: 'c1',
            parent_id: null,
            name: 'Week 1',
            created_at: '2026-01-10T12:00:00Z',
            updated_at: '2026-01-10T12:00:00Z',
          },
        ],
        items,
        next_cursor: null,
      }),
    ),
  )
  mount()
  const folder = (await screen.findByRole('button', { name: 'Week 1' })).closest('tr')!
  const file = new File(['hello'], 'notes.txt', { type: 'text/plain' })
  const dataTransfer = { types: ['Files'], files: [file] }

  fireEvent.dragEnter(window, { dataTransfer })
  fireEvent.dragOver(folder, { dataTransfer })
  expect(await screen.findByText('Drop files into Week 1')).toBeInTheDocument()
  fireEvent.drop(folder, { dataTransfer })

  await waitFor(() => expect(uploads).toHaveLength(1))
  expect(await screen.findByText('Uploads finished')).toBeInTheDocument()
  // The page's own drop zone saw the drop too, and left it to the folder.
  expect(uploads).toHaveLength(1)
})

test('the same file picked again while the first is still uploading is asked about', async () => {
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  server.use(
    http.post(`${API}/courses/c1/files`, async ({ request }) => {
      uploads.push(await request.text())
      await held
      return HttpResponse.json({ items: [item({ id: 'new' })] }, { headers: CORS })
    }),
  )
  const user = userEvent.setup()
  mount()
  expect(await screen.findByRole('button', { name: 'syllabus.pdf' })).toBeInTheDocument()
  const drop = () => {
    const file = new File(['hello'], 'notes.txt', { type: 'text/plain' })
    const dataTransfer = { types: ['Files'], files: [file] }
    fireEvent.dragEnter(window, { dataTransfer })
    fireEvent.drop(window, { dataTransfer })
  }
  drop()
  await waitFor(() => expect(uploads).toHaveLength(1))
  drop()
  const question = await screen.findByRole('alertdialog', { name: 'Some files already exist' })
  await user.click(within(question).getByRole('button', { name: 'Skip these' }))
  release()
  expect(await screen.findByText('Uploads finished')).toBeInTheDocument()
  expect(uploads).toHaveLength(1)
})

test('a folder name already used there shows under the name until it is changed', async () => {
  let code = 'files.folder_name_taken'
  server.use(
    http.post(`${API}/courses/c1/folders`, () =>
      HttpResponse.json(
        { error: { code, params: { name: 'Week 1' }, request_id: 'r' } },
        { status: code === 'files.folder_name_taken' ? 409 : 422 },
      ),
    ),
  )
  const user = userEvent.setup()
  mount()
  await user.click(await screen.findByRole('button', { name: 'New' }))
  await user.click(await screen.findByRole('menuitem', { name: 'New folder' }))
  const dialog = await screen.findByRole('dialog', { name: 'New folder' })
  const name = within(dialog).getByRole('textbox', { name: 'Name' })
  await user.type(name, 'week 1')
  await user.click(within(dialog).getByRole('button', { name: 'Create' }))
  expect(await within(dialog).findByText(/folder named “Week 1”/)).toBeInTheDocument()
  expect(name).toHaveAttribute('aria-invalid', 'true')
  await user.type(name, 's')
  expect(within(dialog).queryByText(/folder named “Week 1”/)).not.toBeInTheDocument()
  expect(name).not.toHaveAttribute('aria-invalid')

  // Any other error is about the request, not the name: it stays below the fields.
  code = 'files.folder_depth'
  await user.click(within(dialog).getByRole('button', { name: 'Create' }))
  expect(await within(dialog).findByText(/three levels deep/)).toBeInTheDocument()
  expect(name).not.toHaveAttribute('aria-invalid')
})

test('a search hit opens the preview on its page', async () => {
  mount()
  await userEvent.type(await screen.findByRole('searchbox'), 'midterm')
  const hit = await screen.findByRole('button', { name: /^syllabus\.pdf\s*p\. 3/ })
  expect(within(hit).getByText('midterm').tagName).toBe('MARK')
  await userEvent.click(hit)
  expect(await screen.findByText('PDF page 3')).toBeInTheDocument()
  // The word searched for is already in the find field, ready to step through.
  expect(screen.getByRole('combobox', { name: /^Find in file/ })).toHaveValue('midterm')
})

test('a search finds folders by name and opens one', async () => {
  server.use(
    http.get(`${API}/courses/c1/files`, () =>
      HttpResponse.json({
        folders: [
          {
            id: 'f1',
            course_id: 'c1',
            parent_id: null,
            name: 'Week 1',
            item_count: 2,
            created_at: '2026-01-10T12:00:00Z',
            updated_at: '2026-01-10T12:00:00Z',
          },
        ],
        items,
        next_cursor: null,
      }),
    ),
  )
  const user = userEvent.setup()
  const { router } = mount()
  await user.type(await screen.findByRole('searchbox'), 'week')
  // The folder row says where it is, under its name.
  const folder = (await screen.findByText('All files')).closest('button')
  expect(within(folder!).getByText('Week').tagName).toBe('MARK')
  await user.click(folder!)
  expect(router.state.location.search).toEqual({ folder: 'f1' })
  expect(screen.getByRole('searchbox')).toHaveValue('')
})

test('a path three folders deep folds its first folder into a menu', async () => {
  const folder = (id: string, parent: string | null, name: string) => ({
    id,
    course_id: 'c1',
    parent_id: parent,
    name,
    item_count: 0,
    created_at: '2026-01-10T12:00:00Z',
    updated_at: '2026-01-10T12:00:00Z',
  })
  server.use(
    http.get(`${API}/courses/c1/files`, () =>
      HttpResponse.json({
        folders: [
          folder('f1', null, 'Lectures'),
          folder('f2', 'f1', 'Week 9'),
          folder('f3', 'f2', 'Notes'),
        ],
        items: [],
        next_cursor: null,
      }),
    ),
  )
  const user = userEvent.setup()
  const { router } = renderWithRouter(<CourseFilesPage scope={scope} />, undefined, {
    path: '/',
    at: '/?folder=f3',
  })
  await user.click(await screen.findByRole('button', { name: 'Parent folders' }))
  expect(screen.getByRole('button', { name: 'Week 9' })).toBeInTheDocument()
  await user.click(await screen.findByRole('menuitem', { name: 'Lectures' }))
  expect(router.state.location.search).toEqual({ folder: 'f1' })
})

test('the search box has one clear button, and Esc clears it too', async () => {
  const user = userEvent.setup()
  mount()
  const box = await screen.findByRole('searchbox')
  expect(screen.queryByRole('button', { name: 'Clear search' })).not.toBeInTheDocument()
  await user.type(box, 'week')
  const field = box.closest<HTMLElement>('[data-slot="input-group"]')!
  await user.click(within(field).getByRole('button', { name: 'Clear search' }))
  expect(box).toHaveValue('')
  expect(box).toHaveFocus()
  await user.type(box, 'week{Escape}')
  expect(box).toHaveValue('')
})

test('a file new from the LMS is marked until opened, and shows where it is kept', async () => {
  const seen = vi.fn<(id: string) => void>()
  const calls: string[] = []
  items = [
    item({
      id: 'offline1',
      folder_id: 'f1',
      display_name: 'Week 3.pdf',
      stored: false,
      follows_source: true,
      local_copy: { state: 'online', error_code: null, saved_version_at: null },
      source_kind: 'lms',
      source_name: 'Canvas',
      url: 'https://q.utoronto.ca/courses/101/files/301',
      unseen: true,
      modified_at: '2026-02-01T12:00:00Z',
    }),
    item({
      id: 'big1',
      folder_id: 'f1',
      display_name: 'Recording.mp4',
      stored: false,
      follows_source: true,
      local_copy: { state: 'failed', error_code: 'files.too_large', saved_version_at: null },
      source_kind: 'lms',
      source_name: 'Canvas',
      url: 'https://q.utoronto.ca/courses/101/files/302',
    }),
  ]
  server.use(
    http.get(`${API}/programs/p1/lms-binding`, () =>
      HttpResponse.json({
        program_id: 'p1',
        connection_id: 'k1',
        connection: { id: 'k1', provider: 'canvas' },
        link_count: 1,
      }),
    ),
    http.get(`${API}/courses/c1/files`, () =>
      HttpResponse.json({
        folders: [makeFolder('f1', 'Lecture slides')],
        items,
        next_cursor: null,
      }),
    ),
    http.post(`${API}/files/:id\\:seen`, ({ params }) => {
      seen(String(params.id))
      items = items.map((i) => ({ ...i, unseen: false }))
      return HttpResponse.json(items[0])
    }),
    http.post(`${API}/files/:id\\:keep-copy`, ({ request }) => {
      calls.push(request.url.split(':').at(-1) ?? '')
      return HttpResponse.json(items[0])
    }),
  )
  const user = userEvent.setup()
  renderWithRouter(<CourseFilesPage scope={scope} />, undefined, {
    path: '/p/$programId',
    at: '/p/p1',
  })
  // The folder holding it is marked too.
  const folder = await screen.findByRole('button', { name: /^Lecture slides/ })
  expect(within(folder).getByText('New')).toBeInTheDocument()
  await user.click(folder)

  const name = await screen.findByRole('button', { name: /^Week 3\.pdf/ })
  expect(within(name).getByText('New')).toBeInTheDocument()
  expect(screen.getAllByText('Canvas')).toHaveLength(2)
  expect(screen.getByText('Read from Canvas')).toBeInTheDocument()

  // Wanted here but not saved: ticked, and the menu says why.
  expect(screen.getByText('Couldn’t save: the file exceeds the size limit')).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Actions for Recording.mp4' }))
  const wanted = await screen.findByRole('menuitemcheckbox', { name: /^Save in Semestra/ })
  expect(wanted).toHaveAttribute('aria-checked', 'true')
  expect(
    within(wanted).getByText('Couldn’t save: the file exceeds the size limit'),
  ).toBeInTheDocument()
  await user.keyboard('{Escape}')

  // Read from Canvas until the user saves it in Semestra.
  await user.click(screen.getByRole('button', { name: 'Actions for Week 3.pdf' }))
  const save = await screen.findByRole('menuitemcheckbox', { name: /^Save in Semestra/ })
  expect(save).toHaveAttribute('aria-checked', 'false')
  expect(within(save).getByText('Still opens if deleted on Canvas.')).toBeInTheDocument()
  await user.click(save)
  await waitFor(() => expect(calls).toEqual(['keep-copy']))

  // Deleting it says what happens: no sync brings it back, and the sync status can restore it.
  await user.click(screen.getByRole('button', { name: 'Actions for Week 3.pdf' }))
  await user.click(await screen.findByRole('menuitem', { name: 'Delete' }))
  const confirm = await screen.findByRole('alertdialog')
  expect(
    within(confirm).getByText(
      "It won't sync from Canvas again. You can restore it under Removed materials in the sync status.",
    ),
  ).toBeInTheDocument()
  await user.click(within(confirm).getByRole('button', { name: 'Cancel' }))

  // Opened: no longer new. Canvas can't be reached: what was read from it last time instead.
  await user.click(name)
  await waitFor(() => expect(seen).toHaveBeenCalledWith('offline1'))
  expect(
    await screen.findByText("Can't read the original from Canvas right now"),
  ).toBeInTheDocument()
  expect(await screen.findByText('Read from page one')).toBeInTheDocument()
  // The sidebar and the find field go by that text instead of waiting for the original.
  const dialog = screen.getByRole('dialog')
  await waitFor(() => expect(dialog.querySelector('[aria-busy="true"]')).toBeNull())
  await user.type(within(dialog).getByRole('combobox', { name: /^Find in file/ }), 'page')
  expect(await within(dialog).findByText('Matches: 1')).toBeInTheDocument()
  await user.clear(within(dialog).getByRole('combobox', { name: /^Find in file/ }))
  // Where else it opens is one entry, not two look-alike icons.
  expect(screen.queryByRole('link', { name: 'Open in new tab' })).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Open in…' }))
  expect((await screen.findAllByRole('menuitem')).map((i) => i.textContent)).toEqual([
    'Open in new tab',
    'Open in Canvas',
  ])
})

test('links ask before leaving, and can remember the site', async () => {
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  mount()
  await userEvent.click(await screen.findByRole('button', { name: 'Piazza' }))
  const dialog = await screen.findByRole('alertdialog')
  expect(dialog).toHaveTextContent('https://piazza.com/class/aps105')
  expect(open).not.toHaveBeenCalled()

  await userEvent.click(within(dialog).getByRole('checkbox', { name: /piazza\.com/ }))
  await userEvent.click(within(dialog).getByRole('button', { name: 'Open' }))
  expect(open).toHaveBeenCalledWith(
    'https://piazza.com/class/aps105',
    '_blank',
    'noopener,noreferrer',
  )
  await waitFor(() =>
    expect(prefs).toContainEqual({
      key: 'files.trusted_domains',
      body: { value: ['piazza.com'] },
    }),
  )

  // Trusted now: the next click opens straight away.
  await userEvent.click(screen.getByRole('button', { name: 'Piazza' }))
  await act(() => Promise.resolve())
  expect(open).toHaveBeenCalledTimes(2)
  open.mockRestore()
})

test('uploads that cannot fit are refused before sending', () => {
  const big = new File(['x'.repeat(10)], 'big.pdf')
  const small = new File(['x'], 'small.pdf')
  const usage = {
    used_bytes: 95,
    files_bytes: 95,
    quota_bytes: 100,
    max_upload_bytes: 8,
    vector_files: 0,
  }
  const plan = planUpload([big, small], usage)
  expect(plan.tooLarge).toEqual([big])
  expect(plan.accepted).toEqual([small])
  expect(plan.room).toBe(true)
  expect(planUpload([small, small, small, small, small, small], usage).room).toBe(false)
  expect(planUpload([big], { ...usage, quota_bytes: 0, max_upload_bytes: 100 }).room).toBe(true)
})

test('search terms are found across the elements a layout cut a word into', () => {
  const root = document.createElement('div')
  root.innerHTML = '<span>The Mid</span><span>term</span> and <span>midterm</span>'
  expect(textRanges(root, ['midterm'], { joined: true }).map(String)).toEqual([
    'Midterm',
    'midterm',
  ])
  // Cells and paragraphs are separate words, and so are lines of a layout.
  root.innerHTML = '<p>data</p><p>base</p>'
  expect(textRanges(root, ['database'])).toEqual([])
  root.innerHTML = '<span>data</span><br /><span>base</span>'
  expect(textRanges(root, ['database'], { joined: true })).toEqual([])
  // A formula's hidden MathML copy is not searched; what KaTeX draws is.
  root.innerHTML =
    '<span class="katex"><span class="katex-mathml">sin</span><span class="katex-html">sin</span></span>'
  expect(textRanges(root, ['sin']).map((r) => r.startContainer.parentElement?.className)).toEqual([
    'katex-html',
  ])
  expect(searchTerms('midterm, 期中考试 a')).toEqual(['midterm', '期中考试'])
  expect(snippetParts('a <mark>b</mark> c')).toEqual([
    { text: 'a ', marked: false },
    { text: 'b', marked: true },
    { text: ' c', marked: false },
  ])
})

/**
 * A source of a file (`<item>:p<from>-<to>`) outside any preview of it, opened by a click the way
 * a source in Sem's answer is: through `useCitationOpen`, which opens a preview there at the
 * cited page (M07 §6.4).
 */
function SourceOpener({ citation }: { citation: string }) {
  const { open, preview } = useCitationOpen(citation)
  return (
    <>
      <button type="button" onClick={open ?? undefined}>
        Open {citation}
      </button>
      {preview.target ? <PreviewDialog target={preview.target} {...preview.props} /> : null}
    </>
  )
}

/** Opens the preview of a source and returns the dialog. */
const openSource = async (citation: string) => {
  renderWithRouter(<SourceOpener citation={citation} />, undefined, {
    path: '/p/$programId',
    at: '/p/p1',
  })
  await userEvent.click(await screen.findByRole('button', { name: `Open ${citation}` }))
  return screen.findByRole('dialog')
}

/** Opens the preview of `itemId` at `page` (or part, or slide) and returns the dialog. */
const openFile = (itemId: string, page = 1) => openSource(`${itemId}:p${page}-${page}`)

const openPreview = () => openFile('i1')

test('a preview opened at a page shows that page', async () => {
  await openFile('i1', 4)
  expect(await screen.findByText('PDF page 4')).toBeInTheDocument()
})

test('an opened PDF takes the keyboard, so the arrow keys scroll it at once', async () => {
  const dialog = await openPreview()
  const file = await within(dialog).findByRole('region', { name: 'File content' })
  await waitFor(() => expect(file).toHaveFocus())
})

test('the preview goes to a page from its thumbnails, and steps through every place a word occurs', async () => {
  const dialog = await openPreview()
  const pages = await within(dialog).findByRole('navigation', { name: 'Pages' })
  await userEvent.click(await within(pages).findByRole('button', { name: 'Page 5' }))
  expect(await within(dialog).findByText('PDF page 5')).toBeInTheDocument()

  // Esc in the page box drops what was typed and leaves the box; the preview stays.
  const box = within(dialog).getByRole('textbox', { name: 'Page' })
  const shown = (box as HTMLInputElement).value
  await userEvent.click(box)
  await userEvent.keyboard('2{Escape}')
  expect(box).toHaveValue(shown)
  expect(box).not.toHaveFocus()
  expect(screen.getByRole('dialog')).toContainElement(document.activeElement as HTMLElement)

  const find = within(dialog).getByRole('combobox', { name: /^Find in file/ })
  await userEvent.type(find, 'midterm')
  // Every place in the file, like ⌘F: twice on page 3, once on page 7.
  expect(await within(dialog).findByText('Matches: 3')).toBeInTheDocument()
  await userEvent.keyboard('{Enter}')
  expect(await within(dialog).findByText('1 / 3')).toBeInTheDocument()
  // The pages with matches are marked among the thumbnails.
  expect(
    await within(pages).findByRole('button', { name: 'Page 3, has matches' }),
  ).toBeInTheDocument()
  await userEvent.keyboard('{Enter}')
  expect(await within(dialog).findByText('2 / 3')).toBeInTheDocument()
  await userEvent.keyboard('{Enter}')
  expect(await within(dialog).findByText('3 / 3')).toBeInTheDocument()
  await userEvent.keyboard('{Shift>}{Enter}{/Shift}')
  expect(await within(dialog).findByText('2 / 3')).toBeInTheDocument()
  // Esc clears the field (there is no list: Sem cannot be asked here).
  await userEvent.keyboard('{Escape}')
  expect(find).toHaveValue('')
})

test("a PDF's sidebar shows its pages or its own bookmarks, and goes to one", async () => {
  const dialog = await openPreview()
  const sidebar = within(dialog).getByRole('group', { name: 'Show in the sidebar' })
  await userEvent.click(within(sidebar).getByRole('button', { name: 'Contents' }))
  const contents = await within(dialog).findByRole('navigation', { name: 'Contents' })
  expect(within(contents).getByRole('button', { name: /Week 1/ })).toBeInTheDocument()
  await userEvent.click(within(contents).getByRole('button', { name: /Signals/ }))
  expect(await within(dialog).findByText('PDF page 3')).toBeInTheDocument()
  // The pages again, from the same switch.
  await userEvent.click(within(sidebar).getByRole('button', { name: 'Thumbnails' }))
  expect(await within(dialog).findByRole('navigation', { name: 'Pages' })).toBeInTheDocument()
})

test.each(['nobookmarks', 'badbookmarks'])(
  'a PDF with %s lists the headings read from it',
  async (id) => {
    items = [item({ id })]
    const dialog = await openFile(id)
    const sidebar = within(dialog).getByRole('group', { name: 'Show in the sidebar' })
    await userEvent.click(within(sidebar).getByRole('button', { name: 'Contents' }))
    const contents = await within(dialog).findByRole('navigation', { name: 'Contents' })
    expect(await within(contents).findByRole('button', { name: /Welcome/ })).toBeInTheDocument()
  },
)

test('Sem opens beside the file, takes a question from the find field, and is open for the next file', async () => {
  const asked: string[] = []
  server.use(
    http.get(`${API}/ai/status`, () =>
      HttpResponse.json({
        items: [{ purpose: 'chat', available: true, source: 'default', model: 'm' }],
      }),
    ),
    http.get(`${API}/ai/providers`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/agent/suggestions`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/agent/skills`, () => HttpResponse.json({ items: [] })),
    http.post(`${API}/agent/*`, async ({ request }) => {
      asked.push(await request.text())
      return HttpResponse.json(
        { error: { code: 'common.unavailable', params: {} } },
        { status: 503 },
      )
    }),
    ...academicsHandlers(defaultWorld()),
  )
  // A document read as text (the PDF stand-in of these tests redraws without end).
  const docx = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  items = [item({ display_name: 'syllabus.docx', mime_type: docx })]
  const dialog = await openPreview()
  const ask = within(dialog).getByRole('button', { name: 'Ask Sem about this file' })
  await userEvent.click(ask)
  const sem = await within(dialog).findByRole('region', { name: 'Sem' })
  expect(ask).toHaveAttribute('aria-pressed', 'true')
  // Opened by the user just now: the caret is in its input.
  const first = await within(sem).findByRole('textbox', { name: 'Message' })
  await waitFor(() => expect(first).toHaveFocus())
  // Esc leaves Sem's input for the file; only the next one would close the preview.
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(first).not.toHaveFocus())
  // The focus goes back to the file, not out of the dialog.
  expect(screen.getByRole('dialog')).toContainElement(document.activeElement as HTMLElement)

  // Ctrl/⌘+Enter in the find field asks Sem instead of finding.
  const find = within(dialog).getByRole('combobox', { name: 'Find in file, or ask Sem' })
  await userEvent.type(find, 'what is graded?')
  expect(asked).toEqual([])
  await userEvent.keyboard('{Control>}{Enter}{/Control}')
  await waitFor(() => expect(asked).not.toEqual([]))
  expect(find).toHaveValue('')
  // With its row picked in the list, Enter asks too, instead of going to the next match.
  await userEvent.type(find, 'page')
  expect(await within(dialog).findByText('Matches: 1')).toBeInTheDocument()
  await userEvent.keyboard('{ArrowDown}{Enter}')
  await waitFor(() => expect(find).toHaveValue(''))
  expect(within(dialog).queryByText('1 / 1')).not.toBeInTheDocument()

  // A new conversation starts empty: the question asked before is not asked again.
  const before = asked.length
  await userEvent.click(within(sem).getByRole('button', { name: 'New conversation' }))
  await within(sem).findByRole('textbox', { name: 'Message' })
  await act(() => new Promise((resolve) => setTimeout(resolve, 100)))
  expect(asked).toHaveLength(before)

  // Like the sidebar, it is open the next time a file is previewed.
  // The dialog's own close button comes last (Sem's panel has one too).
  await userEvent.click(within(dialog).getAllByRole('button', { name: 'Close' }).at(-1)!)
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  await userEvent.click(screen.getByRole('button', { name: 'Open i1:p1-1' }))
  const again = await screen.findByRole('dialog')
  const semAgain = await within(again).findByRole('region', { name: 'Sem' })
  // Open along with the file, it leaves the focus where it was, for reading with the keyboard.
  const input = await within(semAgain).findByRole('textbox', { name: 'Message' })
  await act(() => new Promise((resolve) => setTimeout(resolve, 100)))
  expect(input).not.toHaveFocus()
  // The conversation's code loads the first time: slower than one test usually takes.
}, 15_000)

test('Sem waits until a file has been read, and says why', async () => {
  items = [item({ doc_status: 'processing', page_count: null })]
  const dialog = await openPreview()
  const ask = within(dialog).getByRole('button', { name: 'Ask Sem about this file' })
  expect(ask).toHaveAttribute('aria-disabled', 'true')
  await userEvent.hover(ask)
  expect(
    await screen.findByText('Sem can answer about this file once it has been read'),
  ).toBeInTheDocument()
})

test("a link in a PDF asks before leaving, like the course's other links", async () => {
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  const dialog = await openPreview()
  await userEvent.click(await within(dialog).findByRole('link', { name: 'notes 1' }))
  const leave = await screen.findByRole('alertdialog', { name: 'Open an external site?' })
  expect(leave).toHaveTextContent('https://example.com/notes/1')
  await userEvent.click(within(leave).getByRole('button', { name: 'Open' }))
  expect(open).toHaveBeenCalledWith('https://example.com/notes/1', '_blank', 'noopener,noreferrer')
  open.mockRestore()
})

test('a PDF can be read as the text Semestra recognized in it, formulas typeset', async () => {
  server.use(
    http.get(`${API}/files/:id/document`, ({ params }) =>
      HttpResponse.json({
        item_id: params.id,
        display_name: 'syllabus.pdf',
        page_count: 2,
        pages: [
          {
            page_no: 1,
            markdown:
              'Read from page one ([fee table](https://example.com/fee)), where $V = IR$:\n\n$$P = I^2 R$$\n\n```\n$$a$$\n```',
            ocr_used: true,
            latex: true,
            citation_id: 'x',
          },
          // Not written to the LaTeX rule: a dollar is a dollar.
          {
            page_no: 2,
            markdown: 'Late fee is $5 and the kit costs $10.',
            ocr_used: false,
            latex: false,
            citation_id: 'y',
          },
        ],
        next_page: null,
        citations: [],
      }),
    ),
  )
  const dialog = await openPreview()
  await userEvent.click(await within(dialog).findByRole('button', { name: 'Recognized text' }))
  expect(await within(dialog).findByText(/Read from page one/)).toBeInTheDocument()
  // A formula on a line of its own is shown on its own, one in a sentence inline; code stays code.
  const formulas = within(dialog).getAllByRole('math')
  expect(formulas.map((f) => [f.textContent, f.closest('.katex-display') !== null])).toEqual([
    [expect.stringContaining('V=IR'), false],
    [expect.stringContaining('P=I2R'), true],
  ])
  expect(within(dialog).getByText('$$a$$')).toBeInTheDocument()
  expect(
    await within(dialog).findByText('Late fee is $5 and the kit costs $10.'),
  ).toBeInTheDocument()
  // Find counts what is shown, as it is marked: not the link's address.
  await userEvent.type(within(dialog).getByRole('combobox', { name: /^Find in file/ }), 'fee')
  expect(await within(dialog).findByText('Matches: 2')).toBeInTheDocument()
})

/** jsdom has no scrolling or layout; the virtualizer scrolls with `scrollTo` and measures. */
function scrollable() {
  const tops = new WeakMap<Element, number>()
  const original = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')
  Object.defineProperty(Element.prototype, 'scrollTop', {
    get(this: Element) {
      return tops.get(this) ?? 0
    },
    set(this: Element, top: number) {
      tops.set(this, top)
    },
    configurable: true,
  })
  Object.defineProperty(Element.prototype, 'scrollTo', {
    value(this: Element, options: ScrollToOptions) {
      this.scrollTop = options.top ?? 0
      this.dispatchEvent(new Event('scroll'))
    },
    configurable: true,
  })
  // Pages are measured, and every one is as tall as a page is estimated to be.
  const rect = Element.prototype.getBoundingClientRect
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const tall = this.hasAttribute('data-index')
    return { ...rect.call(this), height: tall ? 360 : 0, width: 700 }
  }
  return () => {
    Element.prototype.getBoundingClientRect = rect
    Reflect.deleteProperty(Element.prototype, 'scrollTo')
    if (original) Object.defineProperty(Element.prototype, 'scrollTop', original)
  }
}

function serveDocumentText(pageCount: number, fail?: (from: number) => boolean) {
  const reads: number[] = []
  server.use(
    http.get(`${API}/files/:id/document`, ({ request }) => {
      const url = new URL(request.url)
      const from = Number(url.searchParams.get('page_from'))
      reads.push(from)
      if (fail?.(from)) return HttpResponse.json({ error: { code: 'boom' } }, { status: 500 })
      const to = Math.min(Number(url.searchParams.get('page_to')), pageCount)
      return HttpResponse.json({
        item_id: 'i1',
        display_name: 'syllabus.pdf',
        page_count: pageCount,
        pages: Array.from({ length: to - from + 1 }, (_, n) => ({
          page_no: from + n,
          markdown: `Text of page ${from + n}`,
          ocr_used: false,
          latex: false,
          citation_id: 'x',
        })),
        next_page: to < pageCount ? to + 1 : null,
        citations: [],
      })
    }),
  )
  return reads
}

test('the recognized text lays out every page and reads only the run being reached', async () => {
  const reads = serveDocumentText(100)
  const restore = scrollable()
  function Reader() {
    const [target, setTarget] = useState(pageTarget(40))
    return (
      <DocumentText
        itemId="i1"
        target={target}
        terms={[]}
        onNavigate={(page) => setTarget(pageTarget(page))}
      />
    )
  }
  renderWithRouter(<Reader />)
  // The run page 40 is in is read, the runs far from the pages shown are not; the page bar knows
  // all 100 pages, and no button asks for more.
  expect(await screen.findByText('of 100')).toBeInTheDocument()
  expect(reads).toContain(31)
  expect(reads).not.toContain(61)
  expect(reads).not.toContain(91)
  expect(screen.getByText('of 100')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /earlier|later/i })).not.toBeInTheDocument()
  restore()
})

test('a run that fails to read shows on its own pages and can be read again', async () => {
  let broken = true
  serveDocumentText(100, (from) => broken && from === 31)
  const restore = scrollable()
  // Page 30 ends the first run, so the pages shown reach into the next one, which fails.
  renderWithRouter(
    <DocumentText itemId="i1" target={pageTarget(30)} terms={[]} onNavigate={() => {}} />,
  )
  expect(await screen.findByText('Text of page 30')).toBeInTheDocument()
  const retry = (await screen.findAllByRole('button', { name: 'Retry' }))[0] as HTMLElement
  broken = false
  await userEvent.click(retry)
  expect(await screen.findByText('Text of page 31')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
  restore()
})

test('a source of a file opens a preview there at the first cited page', async () => {
  items = [item({ display_name: 'notes.txt', original_name: 'notes.txt', mime_type: 'text/plain' })]
  const reads = serveDocumentText(100)
  const restore = scrollable()
  await openSource('i1:p70-95')
  // Page 70 is shown, so its run is read; the run of the source's last page is not reached.
  await waitFor(() => expect(reads).toContain(61))
  expect(reads).not.toContain(91)
  restore()
})

test('the grid shows page images only for PDFs and images, and falls back to the icon', async () => {
  items.push(
    item({
      id: 'd1',
      display_name: 'notes.docx',
      original_name: 'notes.docx',
      mime_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      page_count: 3,
    }),
  )
  const { container } = mount()
  await userEvent.click(await screen.findByRole('button', { name: 'Grid' }))
  await screen.findAllByRole('button', { name: /notes\.docx/ })
  const images = () => [...container.querySelectorAll('img')].map((img) => img.src)
  expect(images()).toEqual([expect.stringContaining('/files/i1/pages/1.png')])
  // The grid has no column headers, so it gets a sort menu.
  expect(screen.getByRole('button', { name: 'Name' })).toBeInTheDocument()

  fireEvent.error(container.querySelector('img') as HTMLImageElement)
  expect(images()).toEqual([])
})

test('a long file list renders only the rows near the screen', async () => {
  items = Array.from({ length: 300 }, (_, n) =>
    item({ id: `f${n}`, display_name: `week-${String(n).padStart(3, '0')}.pdf` }),
  )
  mount()
  expect(await screen.findByRole('button', { name: 'week-000.pdf' })).toBeInTheDocument()
  const shown = screen.getAllByRole('button', { name: /^week-\d+\.pdf$/ }).length
  expect(shown).toBeGreaterThan(5)
  expect(shown).toBeLessThan(100)
})

test('a search matching hundreds of file names renders only the rows near the screen', async () => {
  items = Array.from({ length: 300 }, (_, n) =>
    item({ id: `f${n}`, display_name: `week-${String(n).padStart(3, '0')}.pdf` }),
  )
  mount()
  await userEvent.type(await screen.findByRole('searchbox'), 'week')
  const names = (await screen.findByRole('heading', { name: /^Files\s*\d/ })).closest('section')!
  expect(within(names).getByRole('heading')).toHaveTextContent('300')
  const shown = within(names).getAllByRole('button', { name: /^week-\d+\.pdf/ }).length
  expect(shown).toBeGreaterThan(5)
  expect(shown).toBeLessThan(100)
})

test('the focused name match stays rendered when the page scrolls away from it', async () => {
  items = Array.from({ length: 300 }, (_, n) =>
    item({ id: `f${n}`, display_name: `week-${String(n).padStart(3, '0')}.pdf` }),
  )
  mount()
  await userEvent.type(await screen.findByRole('searchbox'), 'week')
  const first = await screen.findByRole('button', { name: /^week-000\.pdf/ })
  act(() => first.focus())

  // jsdom has no layout: scroll the page by hand, the list moving up with it.
  const scroller = document.scrollingElement ?? document.documentElement
  const list = first.closest('[role="list"]')!
  const offset = 250 * 70
  Object.defineProperty(scroller, 'scrollTop', { configurable: true, get: () => offset })
  list.getBoundingClientRect = () => ({ top: -offset }) as DOMRect
  act(() => scroller.dispatchEvent(new Event('scroll')))
  expect(await screen.findByRole('button', { name: /^week-250\.pdf/ })).toBeInTheDocument()
  expect(first).toHaveFocus()
  // The rows in between are not rendered for it.
  expect(screen.queryByRole('button', { name: /^week-100\.pdf/ })).toBeNull()
  Reflect.deleteProperty(scroller, 'scrollTop')
})

function makeFolder(id: string, name: string, parent_id: string | null = null): FolderOut {
  return {
    item_count: 0,
    id,
    course_id: 'c1',
    parent_id,
    name,
    created_at: '2026-01-10T12:00:00Z',
    updated_at: '2026-01-10T12:00:00Z',
  }
}

test('a folder cannot move into itself, below itself, or deeper than three levels', () => {
  const folders = [
    makeFolder('a', 'A'),
    makeFolder('b', 'B', 'a'),
    makeFolder('c', 'C', 'b'),
    makeFolder('d', 'D'),
  ]
  const tree = folderTree(folders)
  const a: Target = { type: 'folder', folder: folders[0]! }
  const d: Target = { type: 'folder', folder: folders[3]! }
  const file: Target = { type: 'item', item: item({ folder_id: 'a' }) }
  expect(canMoveInto([a], 'a', tree)).toBe(false)
  expect(canMoveInto([a], 'b', tree)).toBe(false)
  expect(canMoveInto([a], 'd', tree)).toBe(false) // A › B › C would sit four deep
  expect(canMoveInto([d], 'b', tree)).toBe(true)
  expect(canMoveInto([d], 'c', tree)).toBe(false)
  // Already there: nothing to do, unless something else in the move is elsewhere.
  expect(canMoveInto([file], 'a', tree)).toBe(false)
  expect(canMoveInto([file, d], 'a', tree)).toBe(true)
  // A new folder in D would be at depth 2, too deep for A (height 3) but fine for files.
  expect(canMoveIntoNewFolder([a], 'd', tree)).toBe(false)
  expect(canMoveIntoNewFolder([file], 'd', tree)).toBe(true)
})

test('checking a file renders its row, not the page or the other rows', async () => {
  server.use(
    http.get(`${API}/courses/c1/files`, () =>
      HttpResponse.json({ folders: [makeFolder('f1', 'Labs')], items, next_cursor: null }),
    ),
  )
  const user = userEvent.setup()
  mount()
  await screen.findByRole('checkbox', { name: 'Select syllabus.pdf' })
  await whenIdle()
  const renders = await countRenders(() =>
    user.click(screen.getByRole('checkbox', { name: 'Select syllabus.pdf' })),
  )
  expect(screen.getByText('1 selected')).toBeInTheDocument()
  expect(renders.get('CourseFiles')).toBe(0)
  expect(renders.get('FileRow')).toBe(1)
  expect(renders.get('FolderRow')).toBe(0)
  expect(renders.get('NameCell')).toBe(0)
  expect(renders.get('ItemMenu')).toBe(0)
})

test('selected files move together to a folder picked in the tree', async () => {
  const moves: unknown[] = []
  server.use(
    http.get(`${API}/courses/c1/files`, () =>
      HttpResponse.json({
        folders: [makeFolder('f1', 'Week 1'), makeFolder('f2', 'Slides', 'f1')],
        items,
        next_cursor: null,
      }),
    ),
    http.post(`${API}/courses/c1/files\\:move`, async ({ request }) => {
      moves.push(await request.json())
      return HttpResponse.json({ moved: 2 })
    }),
  )
  const user = userEvent.setup()
  mount()
  await user.click(await screen.findByRole('checkbox', { name: 'Select syllabus.pdf' }))
  await user.click(screen.getByRole('checkbox', { name: 'Select Piazza' }))
  expect(screen.getByText('2 selected')).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Move to…' }))

  const dialog = await screen.findByRole('dialog', { name: 'Move 2 items' })
  // Where they are now is not a destination.
  expect(within(dialog).getByRole('button', { name: 'All files' })).toBeDisabled()
  const here = within(dialog).getByRole('button', { name: 'Move here' })
  expect(here).toBeDisabled()
  await user.click(within(dialog).getByRole('button', { name: 'Slides' }))
  await user.click(here)

  // One request, so either both move or neither does.
  await waitFor(() =>
    expect(moves).toEqual([{ item_ids: ['i1', 'l1'], folder_ids: [], to_folder_id: 'f2' }]),
  )
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(screen.queryByText('2 selected')).not.toBeInTheDocument()
})

test('chosen files and folders download together as one archive, links left out, or say why not', async () => {
  server.use(
    http.get(`${API}/courses/c1/files`, () =>
      HttpResponse.json({ folders: [makeFolder('f1', 'Labs')], items, next_cursor: null }),
    ),
  )
  const user = userEvent.setup()
  renderWithRouter(
    <>
      <CourseFilesPage scope={scope} />
      <UploadsHost />
      <Toaster />
    </>,
  )
  await user.click(await screen.findByRole('checkbox', { name: 'Select Piazza' }))
  // Only a link: nothing to download.
  expect(screen.queryByRole('button', { name: 'Download' })).not.toBeInTheDocument()
  await user.click(screen.getByRole('checkbox', { name: 'Select syllabus.pdf' }))
  expect(screen.getByRole('button', { name: 'Download' })).toHaveAttribute(
    'href',
    `${API}/files/i1/content?disposition=attachment`,
  )
  await user.click(
    screen.getByRole('button', { name: 'Labs' }).closest('tr')!.querySelector('[role=checkbox]')!,
  )
  // More than one: an archive. The choice is posted first (so a refusal can be shown), then the
  // browser downloads the archive at the short address the server answered with.
  const saved: string[] = []
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    saved.push(this.href)
  })
  const asked: unknown[] = []
  server.use(
    http.post(`${API}/courses/c1/files:download`, async ({ request }) => {
      asked.push(await request.json())
      return HttpResponse.json({ download_id: 'd1' })
    }),
  )
  await user.click(screen.getByRole('button', { name: 'Download' }))
  await waitFor(() => expect(saved).toEqual([`${API}/file-downloads/d1`]))
  expect(asked).toEqual([{ item_ids: ['i1'], folder_ids: ['f1'] }])

  // None of them could be read: an error, nothing saved.
  server.use(
    http.post(`${API}/courses/c1/files:download`, () =>
      HttpResponse.json(
        { error: { code: 'files.download_unavailable', params: {}, request_id: 'r' } },
        { status: 502 },
      ),
    ),
  )
  await user.click(screen.getByRole('button', { name: 'Download' }))
  expect(
    await screen.findByText("The files couldn't be read from where they're kept. Try again later."),
  ).toBeInTheDocument()
  expect(saved).toEqual([`${API}/file-downloads/d1`])
})

const job = (status: string, step: string | null) => ({
  id: 'j1',
  kind: 'files.organize',
  status,
  progress: status === 'succeeded' ? 100 : 40,
  step,
  step_current: step ? 12 : null,
  step_total: step ? 26 : null,
  result: null,
  error_code: null,
  error_params: null,
  attempts: 1,
  max_attempts: 1,
  cancel_requested: false,
  created_at: '2026-01-10T12:00:00Z',
  started_at: '2026-01-10T12:00:00Z',
  finished_at: null,
})

test('organizing reads again when the last plan has nothing left to move', async () => {
  let started = 0
  server.use(
    http.get(`${API}/courses/c1/files\\:organize`, () =>
      HttpResponse.json(
        started
          ? { job: job('running', 'reading'), plan: null }
          : // The files of the last plan were all moved since.
            { job: null, plan: { moves: [], left: 4 } },
      ),
    ),
    http.post(`${API}/courses/c1/files\\:organize`, () => {
      started += 1
      return HttpResponse.json(job('running', 'reading'))
    }),
    http.get(`${API}/jobs/j1`, () => HttpResponse.json(job('running', 'reading'))),
  )
  const user = userEvent.setup()
  mount()
  await user.click(await screen.findByRole('button', { name: 'Organize' }))

  const dialog = await screen.findByRole('dialog', { name: 'Organize files' })
  expect(await within(dialog).findByText(/Reading files/)).toBeInTheDocument()
  expect(started).toBe(1)
  // It can go on while the user does something else.
  await user.click(within(dialog).getByRole('button', { name: 'Continue in background' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
})

test('a plan waiting for review moves only the files kept', async () => {
  items = [
    item({ id: 'a', display_name: 'Lecture 3.pdf' }),
    item({ id: 'b', display_name: 'scan_0031.pdf' }),
  ]
  const applied: unknown[] = []
  server.use(
    http.get(`${API}/courses/c1/files\\:organize`, () =>
      HttpResponse.json({
        job: null,
        plan: {
          moves: [
            {
              item_id: 'a',
              type: 'lectures',
              folder_id: null,
              folder_name: 'Lectures',
              new_folder: true,
              from_folder_id: null,
            },
            {
              item_id: 'b',
              type: 'exams',
              folder_id: null,
              folder_name: 'Past exams',
              new_folder: true,
              from_folder_id: null,
            },
          ],
          left: 3,
        },
      }),
    ),
    http.post(`${API}/courses/c1/files\\:organize-apply`, async ({ request }) => {
      applied.push(await request.json())
      return HttpResponse.json({ moved: 1 })
    }),
  )
  const user = userEvent.setup()
  mount()
  // The plan waits: the button opens it instead of starting again.
  await user.click(await screen.findByRole('button', { name: 'Organize' }))

  const dialog = await screen.findByRole('dialog', { name: 'Organize files' })
  expect(await within(dialog).findByRole('region', { name: 'Past exams' })).toBeInTheDocument()
  expect(within(dialog).getByText('3 other files stay where they are.')).toBeInTheDocument()
  await user.click(within(dialog).getByRole('checkbox', { name: 'Lecture 3.pdf' }))
  await user.click(within(dialog).getByRole('button', { name: 'Move files (1)' }))

  await waitFor(() => expect(applied).toEqual([{ item_ids: ['b'] }]))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
})

test('back, forward and up move between the folders shown, by button and by key', async () => {
  server.use(
    http.get(`${API}/courses/c1/files`, () =>
      HttpResponse.json({
        folders: [makeFolder('f1', 'Week 1'), makeFolder('f2', 'Slides', 'f1')],
        items: [],
        next_cursor: null,
      }),
    ),
  )
  const user = userEvent.setup()
  const { router } = mount()
  const back = await screen.findByRole('button', { name: 'Back' })
  const forward = screen.getByRole('button', { name: 'Forward' })
  const up = screen.getByRole('button', { name: 'Up one folder' })
  expect(back).toHaveAttribute('aria-disabled', 'true')
  expect(up).toHaveAttribute('aria-disabled', 'true')

  await user.click(screen.getByRole('button', { name: 'Week 1' }))
  await user.click(await screen.findByRole('button', { name: 'Slides' }))
  await waitFor(() => expect(router.state.location.search).toEqual({ folder: 'f2' }))

  await user.click(up)
  await waitFor(() => expect(router.state.location.search).toEqual({ folder: 'f1' }))
  await user.click(back)
  await waitFor(() => expect(router.state.location.search).toEqual({ folder: 'f2' }))
  expect(forward).not.toHaveAttribute('aria-disabled', 'true')
  await user.keyboard('{Alt>}{ArrowLeft}{/Alt}')
  await waitFor(() => expect(router.state.location.search).toEqual({ folder: 'f1' }))
  await user.click(forward)
  await waitFor(() => expect(router.state.location.search).toEqual({ folder: 'f2' }))
  await user.keyboard('{Alt>}{ArrowUp}{/Alt}')
  await waitFor(() => expect(router.state.location.search).toEqual({ folder: 'f1' }))
})

test('the back button follows the browser history, so the two never disagree', async () => {
  server.use(
    http.get(`${API}/courses/c1/files`, () =>
      HttpResponse.json({
        folders: [makeFolder('f1', 'Week 1'), makeFolder('f2', 'Slides', 'f1')],
        items: [],
        next_cursor: null,
      }),
    ),
  )
  const user = userEvent.setup()
  const { router } = mount()
  await user.click(await screen.findByRole('button', { name: 'Week 1' }))
  await user.click(await screen.findByRole('button', { name: 'Slides' }))
  act(() => router.history.back())
  await waitFor(() => expect(router.state.location.search).toEqual({ folder: 'f1' }))
  await user.click(screen.getByRole('button', { name: 'Back' }))
  await waitFor(() => expect(router.state.location.search).toEqual({}))
  expect(screen.getByRole('button', { name: 'Back' })).toHaveAttribute('aria-disabled', 'true')
})

test('a search in a folder covers its subfolders, and can widen to the course', async () => {
  items = [
    item({ id: 'i1', display_name: 'notes a.pdf', folder_id: 'f2' }),
    item({ id: 'i2', display_name: 'notes b.pdf', folder_id: 'f3' }),
  ]
  server.use(
    http.get(`${API}/courses/c1/files`, () =>
      HttpResponse.json({
        folders: [
          makeFolder('f1', 'Week 1'),
          makeFolder('f2', 'Slides', 'f1'),
          makeFolder('f3', 'Week 2'),
        ],
        items,
        next_cursor: null,
      }),
    ),
  )
  const user = userEvent.setup()
  mount()
  await user.click(await screen.findByRole('button', { name: 'Week 1' }))
  await user.type(screen.getByRole('searchbox'), 'notes')
  const scopes = screen.getByRole('group', { name: 'Search in' })
  expect(within(scopes).getByRole('button', { name: 'This folder' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  expect(await screen.findByText('Week 1 › Slides')).toBeInTheDocument()
  expect(screen.queryByText('Week 2')).not.toBeInTheDocument()
  await waitFor(() => expect(searches.at(-1)).toMatchObject({ folder_id: 'f1' }))

  await user.click(within(scopes).getByRole('button', { name: 'This course' }))
  expect(await screen.findByText('Week 2')).toBeInTheDocument()
  await waitFor(() => expect(searches.at(-1)).toMatchObject({ folder_id: null }))
})

test('going up clears a search so the folder it opens is what shows', async () => {
  server.use(
    http.get(`${API}/courses/c1/files`, () =>
      HttpResponse.json({
        folders: [makeFolder('f1', 'Week 1')],
        items: [],
        next_cursor: null,
      }),
    ),
  )
  const user = userEvent.setup()
  mount()
  await user.click(await screen.findByRole('button', { name: 'Week 1' }))
  const box = screen.getByRole('searchbox')
  await user.type(box, 'zzz')
  await user.click(screen.getByRole('button', { name: 'Up one folder' }))
  await waitFor(() => expect(box).toHaveValue(''))
})

test('the folder and the previewed file are in the address, so back and reload return there', async () => {
  items = [item({ folder_id: 'f2' })]
  server.use(
    http.get(`${API}/courses/c1/files`, () =>
      HttpResponse.json({
        folders: [makeFolder('f1', 'Week 1'), makeFolder('f2', 'Slides', 'f1')],
        items,
        next_cursor: null,
      }),
    ),
  )
  const user = userEvent.setup()
  const { router, container } = mount()
  await user.click(await screen.findByRole('button', { name: 'Week 1' }))
  await user.click(await screen.findByRole('button', { name: 'Slides' }))
  expect(router.state.location.search).toEqual({ folder: 'f2' })
  // The trail's items sit side by side in the list, separators between them.
  expect(container.querySelector('li li')).toBeNull()

  await user.click(await screen.findByRole('button', { name: 'syllabus.pdf' }))
  expect(await screen.findByText('PDF page 1')).toBeInTheDocument()
  expect(router.state.location.search).toEqual({ folder: 'f2', file: 'i1' })

  act(() => router.history.back())
  await waitFor(() => expect(screen.queryByText('PDF page 1')).not.toBeInTheDocument())
  act(() => router.history.back())
  expect(await screen.findByRole('button', { name: 'Slides' })).toBeInTheDocument()
  expect(router.state.location.search).toEqual({ folder: 'f1' })
})

test('a link opens the folder and file it names, and one that is gone goes up instead', async () => {
  items = [item({ folder_id: 'f1' })]
  server.use(
    http.get(`${API}/courses/c1/files`, () =>
      HttpResponse.json({ folders: [makeFolder('f1', 'Week 1')], items, next_cursor: null }),
    ),
  )
  const opened = renderWithRouter(<CourseFilesPage scope={scope} />, undefined, {
    path: '/',
    at: '/?folder=f1&file=i1',
  })
  expect(await screen.findByText('PDF page 1')).toBeInTheDocument()
  expect(screen.getAllByText('Week 1').length).toBeGreaterThan(0)
  opened.unmount()

  const gone = renderWithRouter(<CourseFilesPage scope={scope} />, undefined, {
    path: '/',
    at: '/?folder=gone&file=gone',
  })
  expect(await screen.findByRole('button', { name: 'Week 1' })).toBeInTheDocument()
  await waitFor(() => expect(gone.router.state.location.search).toEqual({}))
  // The preview may still be playing its closing animation.
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
})

test('on a term page the course opened is in the address too, and back to all courses leaves it', async () => {
  server.use(
    http.get(`${API}/programs/p1/courses`, () =>
      HttpResponse.json({
        items: [course({ id: 'c1', code: 'APS105H1', term_ids: ['t1'] })],
        next_cursor: null,
      }),
    ),
    http.get(`${API}/courses/c1/files`, () =>
      HttpResponse.json({ folders: [makeFolder('f1', 'Week 1')], items, next_cursor: null }),
    ),
  )
  const user = userEvent.setup()
  const { router } = renderWithRouter(
    <>
      <TermFilesPage scope={{ kind: 'term', programId: 'p1', termId: 't1' }} />
      <UploadsHost />
    </>,
    undefined,
    { path: '/', at: '/?course=c1&folder=f1' },
  )
  expect(await screen.findByText('Week 1')).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'All courses' }))
  expect(await screen.findByRole('button', { name: /APS105H1/ })).toBeInTheDocument()
  expect(router.state.location.search).toEqual({})
})

test('a course opened on a term page keeps the preview of a file of another course', async () => {
  items = [item({ course_id: 'c2' })]
  server.use(
    http.get(`${API}/programs/p1/courses`, () =>
      HttpResponse.json({
        items: [
          course({ id: 'c1', code: 'APS105H1', term_ids: ['t1'] }),
          course({ id: 'c2', code: 'APS112H1', term_ids: ['t1'] }),
        ],
        next_cursor: null,
      }),
    ),
    http.get(`${API}/courses/c1/files`, () =>
      HttpResponse.json({ folders: [makeFolder('f1', 'Week 1')], items: [], next_cursor: null }),
    ),
    // The other course's files come later: until then the file is not known to be gone.
    http.get(`${API}/courses/c2/files`, async () => {
      await delay(200)
      return HttpResponse.json({ folders: [], items, next_cursor: null })
    }),
  )
  const { router } = renderWithRouter(
    <>
      <TermFilesPage scope={{ kind: 'term', programId: 'p1', termId: 't1' }} />
      <UploadsHost />
    </>,
    undefined,
    { path: '/', at: '/?course=c1&file=i1' },
  )
  expect(await screen.findByText('PDF page 1')).toBeInTheDocument()
  await waitFor(() => expect(router.state.location.search).toEqual({ course: 'c1', file: 'i1' }))
})

test('closing a preview leaves no step behind: back goes where the page was before it', async () => {
  const user = userEvent.setup()
  const { router } = renderWithRouter(<CourseFilesPage scope={scope} />, undefined, {
    path: '/',
    at: '/?from=1',
  })
  await user.click(await screen.findByRole('button', { name: 'syllabus.pdf' }))
  expect(await screen.findByText('PDF page 1')).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Close' }))
  await waitFor(() => expect(router.state.location.search).toEqual({ from: 1 }))
  // Closing went back a step, so the step before is the page as it was, not the preview again.
  expect(router.history.canGoBack()).toBe(false)

  // Opened from a link, the preview closes in place.
  act(() => router.history.push('/?file=i1'))
  expect(await screen.findByText('PDF page 1')).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Close' }))
  await waitFor(() => expect(router.state.location.search).toEqual({}))
  expect(router.history.length).toBe(2)
  act(() => router.history.back())
  await waitFor(() => expect(router.state.location.search).toEqual({ from: 1 }))
})

test('on a phone a new file is marked in its folder and is not new once opened', async () => {
  const seen = vi.fn<(id: string) => void>()
  items = [item({ id: 'n1', folder_id: 'f1', display_name: 'Week 3.pdf', unseen: true })]
  server.use(
    http.get(`${API}/courses/c1/files`, () =>
      HttpResponse.json({
        folders: [makeFolder('f1', 'Lecture slides')],
        items,
        next_cursor: null,
      }),
    ),
    http.post(`${API}/files/:id\\:seen`, ({ params }) => {
      seen(String(params.id))
      return HttpResponse.json({ ...items[0], unseen: false })
    }),
  )
  const user = userEvent.setup()
  renderWithRouter(<CourseFilesMobile scope={scope} />, undefined, {
    path: '/p/$programId',
    at: '/p/p1',
  })
  const folder = await screen.findByRole('button', { name: /^Lecture slides/ })
  expect(within(folder).getByText('New')).toBeInTheDocument()
  await user.click(folder)
  const file = await screen.findByRole('link', { name: /^Week 3\.pdf/ })
  // jsdom does not open the new tab; the click is what counts.
  file.addEventListener('click', (event) => event.preventDefault())
  await user.click(file)
  await waitFor(() => expect(seen).toHaveBeenCalledWith('n1'))
})

test('a text file Semestra has read opens at a cited part, is shown as written, and can be found in', async () => {
  items = [item({ display_name: 'notes.txt', original_name: 'notes.txt', mime_type: 'text/plain' })]
  server.use(
    http.get(`${API}/files/:id/document`, () =>
      HttpResponse.json({
        item_id: 'i1',
        display_name: 'notes.txt',
        page_count: 2,
        pages: [1, 2].map((n) => ({
          page_no: n,
          markdown: n === 2 ? 'Lab *two* is due Friday' : 'Lab one',
          ocr_used: false,
          latex: false,
          citation_id: 'x',
        })),
        next_page: null,
        citations: [],
      }),
    ),
  )
  const dialog = await openFile('i1', 2)
  // Its signs stay as written, not read as Markdown.
  expect(await within(dialog).findByText('Lab *two* is due Friday')).toBeInTheDocument()
  expect(within(dialog).getByText('Part 2')).toBeInTheDocument()
  // Like any other file it has its contents beside it and the find field.
  expect(within(dialog).getByRole('button', { name: 'Hide sidebar' })).toBeInTheDocument()
  // Its text zooms from the page bar, the way a PDF does.
  await userEvent.click(within(dialog).getByRole('button', { name: 'Zoom in' }))
  expect(within(dialog).getByRole('textbox', { name: 'Zoom' })).toHaveValue('125%')
  await userEvent.type(within(dialog).getByRole('combobox', { name: /^Find in file/ }), 'lab')
  expect(await within(dialog).findByText('Matches: 2')).toBeInTheDocument()
})

test('the pages of slides are slides', async () => {
  items = [
    item({
      display_name: 'week1.pptx',
      original_name: 'week1.pptx',
      mime_type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    }),
  ]
  const dialog = await openFile('i1')
  expect(await within(dialog).findByText('Slide 1')).toBeInTheDocument()
})

test('an empty file says so', async () => {
  items = [
    item({
      display_name: 'empty.txt',
      original_name: 'empty.txt',
      mime_type: 'text/plain',
      doc_status: 'failed',
      page_count: null,
    }),
  ]
  server.use(http.get(`${API}/files/:id/content`, () => new HttpResponse('')))
  const dialog = await openFile('i1')
  expect(await within(dialog).findByText('This file is empty')).toBeInTheDocument()
})

test('a damaged PDF offers to download it, not to try again', async () => {
  items = [item({ id: 'broken1', display_name: 'broken.pdf', original_name: 'broken.pdf' })]
  const dialog = await openFile('broken1')
  expect(await within(dialog).findByText(/It may be damaged/)).toBeInTheDocument()
  expect(within(dialog).queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
  // The header's download, and the one the error offers.
  expect(within(dialog).getAllByRole('button', { name: 'Download' })).toHaveLength(2)
})

test('a picture shows a spinner until it arrives, zooms from the page bar, and says when it fails', async () => {
  items = [
    item({
      display_name: 'board.jpg',
      original_name: 'board.jpg',
      mime_type: 'image/jpeg',
      doc_status: 'none',
      page_count: null,
    }),
  ]
  const dialog = await openFile('i1')
  expect(within(dialog).getByRole('status', { name: 'Loading file' })).toBeInTheDocument()
  const picture = within(dialog).getByRole('img', { name: 'board.jpg' })
  fireEvent.load(picture)
  expect(within(dialog).queryByRole('status', { name: 'Loading file' })).not.toBeInTheDocument()
  const zoom = within(dialog).getByRole('textbox', { name: 'Zoom' })
  expect(zoom).toHaveValue('100%')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Zoom in' }))
  expect(zoom).toHaveValue('125%')
  // No pages to turn.
  expect(within(dialog).queryByRole('textbox', { name: 'Page' })).not.toBeInTheDocument()

  fireEvent.error(picture)
  expect(await within(dialog).findByText("The file couldn't be shown")).toBeInTheDocument()
  expect(within(dialog).getByRole('button', { name: 'Retry' })).toBeInTheDocument()
})

test('a new folder is listed when the dialog closes, with its answer, while the refetch is still out', async () => {
  let loaded = false
  server.use(
    // The list loads once; refetches after the save never answer (M00 §4.7: not waited for).
    http.get(`${API}/courses/c1/files`, async () => {
      if (loaded) await new Promise(() => {})
      loaded = true
      return HttpResponse.json({ folders: [], items, next_cursor: null })
    }),
    http.post(`${API}/courses/c1/folders`, () =>
      HttpResponse.json(makeFolder('f9', 'Week 9'), { status: 201 }),
    ),
  )
  const user = userEvent.setup()
  mount()
  await user.click(await screen.findByRole('button', { name: 'New' }))
  await user.click(await screen.findByRole('menuitem', { name: 'New folder' }))
  const dialog = await screen.findByRole('dialog', { name: 'New folder' })
  await user.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Week 9')
  await user.click(within(dialog).getByRole('button', { name: 'Create' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(screen.getByRole('button', { name: 'Week 9' })).toBeInTheDocument()
})

test('a deleted file leaves the list at once, and comes back with a toast when the server refuses', async () => {
  onTestFinished(() => void toast.dismiss())
  const noAnswer = () => {}
  let answer: (response: Response) => void = noAnswer
  server.use(
    http.post(
      `${API}/courses/c1/files\\:delete`,
      () => new Promise<Response>((resolve) => (answer = resolve)),
    ),
  )
  const user = userEvent.setup()
  renderWithRouter(
    <>
      <CourseFilesPage scope={scope} />
      <UploadsHost />
      <Toaster />
    </>,
  )
  await user.click(await screen.findByRole('button', { name: 'Actions for syllabus.pdf' }))
  await user.click(await screen.findByRole('menuitem', { name: 'Delete' }))
  await user.click(
    within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' }),
  )
  // Gone, and the confirmation closed, before the server answers.
  await waitFor(() => expect(screen.queryByRole('button', { name: 'syllabus.pdf' })).toBeNull())
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  await waitFor(() => expect(answer).not.toBe(noAnswer))
  answer(
    HttpResponse.json(
      { error: { code: 'common.internal', params: {}, request_id: 'r' } },
      { status: 500 },
    ),
  )
  expect(await screen.findByRole('button', { name: 'syllabus.pdf' })).toBeInTheDocument()
  expect(await screen.findByText('Something went wrong. Try again.')).toBeInTheDocument()
})

test('selected files that the server refuses to delete come back still selected', async () => {
  server.use(
    http.post(`${API}/courses/c1/files\\:delete`, () =>
      HttpResponse.json(
        { error: { code: 'common.internal', params: {}, request_id: 'r' } },
        { status: 500 },
      ),
    ),
  )
  const user = userEvent.setup()
  renderWithRouter(
    <>
      <CourseFilesPage scope={scope} />
      <UploadsHost />
      <Toaster />
    </>,
  )
  await user.click(await screen.findByRole('checkbox', { name: 'Select syllabus.pdf' }))
  await user.click(screen.getByRole('checkbox', { name: 'Select Piazza' }))
  await user.click(screen.getByRole('button', { name: 'Delete' }))
  await user.click(
    within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' }),
  )
  expect(await screen.findByText('Something went wrong. Try again.')).toBeInTheDocument()
  expect(await screen.findByRole('checkbox', { name: 'Select syllabus.pdf' })).toBeChecked()
  expect(screen.getByRole('checkbox', { name: 'Select Piazza' })).toBeChecked()
  expect(screen.getByText('2 selected')).toBeInTheDocument()
})
