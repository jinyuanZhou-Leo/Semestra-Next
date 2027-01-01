import type { FolderOut, ItemOut } from '@semestra/api-client'
import type { DesktopCopies } from '@semestra/desktop-bridge'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { toast } from 'sonner'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { installApp, removeApp } from '@/modules/desktop/test-app'
import { API, renderWithRouter, server } from '@/test-utils'
import { Toaster } from '@/ui/sonner'
import { UploadsHost } from './components/UploadsHost'
import CourseFilesPage from './pages/CourseFilesPage'

const at = '2026-01-10T12:00:00Z'
let version = 0

const folder = (id: string, name: string, parent_id: string | null = null): FolderOut => ({
  id,
  course_id: 'c1',
  parent_id,
  item_count: 1,
  name,
  created_at: at,
  updated_at: at,
})

const file = (id: string, display_name: string, change: Partial<ItemOut> = {}): ItemOut => ({
  id,
  course_id: 'c1',
  folder_id: null,
  kind: 'file',
  display_name,
  original_name: display_name,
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
  created_at: at,
  // Its own in each test: copies made in one are not used again in the next.
  updated_at: `2026-01-10T12:00:${String(version).padStart(2, '0')}Z`,
  modified_at: at,
  ...change,
})

const CORS = {
  'Access-Control-Allow-Origin': window.location.origin,
  'Access-Control-Allow-Credentials': 'true',
  'Access-Control-Allow-Headers': '*',
}

let moves: unknown[]
let uploads: number

beforeEach(() => {
  version += 1
  moves = []
  uploads = 0
  server.use(
    http.get(`${API}/ai/status`, () => HttpResponse.json({ items: [] })),
    http.post(`${API}/me/ui-state\\:get`, () => HttpResponse.json({ items: {} })),
    http.get(`${API}/courses/c1/files\\:organize`, () =>
      HttpResponse.json({ job: null, plan: null }),
    ),
    http.get(`${API}/files-usage`, () =>
      HttpResponse.json({
        used_bytes: 0,
        files_bytes: 0,
        quota_bytes: null,
        max_upload_bytes: 26_214_400,
        vector_files: 0,
      }),
    ),
    http.get(`${API}/courses/c1/files`, () =>
      HttpResponse.json({
        folders: [folder('w1', 'Week 1'), folder('s', 'Slides', 'w1'), folder('w2', 'Week 2')],
        items: [
          file('i1', 'syllabus.pdf'),
          file('i2', 'signals.pdf', { folder_id: 's' }),
          file('l1', 'Piazza', { kind: 'link', folder_id: 'w1', url: 'https://piazza.com' }),
        ],
        next_cursor: null,
      }),
    ),
    http.post(`${API}/courses/c1/files\\:move`, async ({ request }) => {
      moves.push(await request.json())
      return HttpResponse.json({})
    }),
    http.post(`${API}/courses/c1/files\\:check-duplicates`, () =>
      HttpResponse.json({ duplicates: [] }),
    ),
    // Uploads go through XHR for their progress: a cross-origin preflight in tests.
    http.options(
      `${API}/courses/c1/files`,
      () => new HttpResponse(null, { status: 204, headers: CORS }),
    ),
    http.post(`${API}/courses/c1/files`, () => {
      uploads += 1
      return HttpResponse.json({ items: [file('new', 'syllabus.pdf')] }, { headers: CORS })
    }),
  )
})
afterEach(() => {
  removeApp()
  // Sonner keeps them for the next test's page.
  toast.dismiss()
})

async function mount() {
  renderWithRouter(
    <>
      <CourseFilesPage scope={{ kind: 'course', programId: 'p1', courseId: 'c1' }} />
      <UploadsHost />
      <Toaster />
    </>,
  )
  await screen.findByRole('button', { name: 'syllabus.pdf' })
}

const pointer = { isPrimary: true, button: 0, pointerId: 1 }
/** Picks an entry up and takes it to the window's edge. */
async function dragOut(name: string) {
  fireEvent.pointerDown(screen.getByRole('button', { name }), {
    ...pointer,
    clientX: 200,
    clientY: 200,
  })
  fireEvent.pointerMove(document, { ...pointer, clientX: 220, clientY: 220 })
  await act(async () => undefined)
  await act(async () => {
    fireEvent.pointerMove(document, { ...pointer, clientX: 0, clientY: 220 })
  })
}

test('a file taken out of the window goes on as a drag of the system, once its copy is there', async () => {
  const { bridge } = installApp()
  let ready = (_prepared: DesktopCopies) => {}
  bridge.files.prepareDrag.mockImplementation(
    () => new Promise<DesktopCopies>((resolve) => (ready = resolve)),
  )
  await mount()
  await dragOut('syllabus.pdf')
  expect(bridge.files.prepareDrag).toHaveBeenCalledWith([
    { url: expect.stringContaining('/files/i1/content?disposition=attachment') },
  ])
  // Let go too early: said, and nothing is left hanging.
  await act(async () => {
    fireEvent.pointerUp(document, { ...pointer, clientX: 0, clientY: 220 })
  })
  expect(await screen.findByText(/weren’t ready in time/)).toBeInTheDocument()
  await act(async () => ready({ id: 'copies', missing: [] }))
  expect(bridge.files.drag).not.toHaveBeenCalled()

  // The second time they are.
  await dragOut('syllabus.pdf')
  await waitFor(() => expect(bridge.files.drag).toHaveBeenCalledWith('copies'))
  expect(bridge.files.prepareDrag).toHaveBeenCalledOnce()
})

test('a folder goes with the files in it, in their folders', async () => {
  const { bridge } = installApp()
  await mount()
  await dragOut('Week 1')
  expect(bridge.files.prepareDrag).toHaveBeenCalledWith([
    { url: expect.stringContaining('/files/i2/content'), folders: ['Week 1', 'Slides'] },
  ])
  await waitFor(() => expect(bridge.files.drag).toHaveBeenCalled())
})

test('copies that cannot be made are said', async () => {
  const { bridge } = installApp()
  bridge.files.prepareDrag.mockRejectedValue(new Error('502 for a file'))
  await mount()
  await dragOut('syllabus.pdf')
  expect(await screen.findByText('Couldn’t copy the files')).toBeInTheDocument()
  expect(bridge.files.drag).not.toHaveBeenCalled()
})

test('files that cannot be had are named, and the others go without them', async () => {
  const { bridge } = installApp()
  bridge.files.prepareDrag.mockResolvedValue({ id: 'copies', missing: [0] })
  await mount()
  await dragOut('Week 1')
  await waitFor(() => expect(bridge.files.drag).toHaveBeenCalledWith('copies'))
  expect(await screen.findByText(/Couldn’t copy 1 of the files: signals\.pdf/)).toBeInTheDocument()
})

test('a move that only touched the edge says nothing of copies', async () => {
  const { bridge } = installApp()
  let fail = (_error: Error) => {}
  bridge.files.prepareDrag.mockImplementation(
    () => new Promise<DesktopCopies>((_, reject) => (fail = reject)),
  )
  await mount()
  await dragOut('syllabus.pdf')
  fireEvent.pointerMove(document, { ...pointer, clientX: 200, clientY: 220 })
  await act(async () => fail(new Error('502 for a file')))
  expect(screen.queryByText('Couldn’t copy the files')).not.toBeInTheDocument()
  // Out again, it is tried again.
  await act(async () => {
    fireEvent.pointerMove(document, { ...pointer, clientX: 0, clientY: 220 })
  })
  expect(bridge.files.prepareDrag).toHaveBeenCalledTimes(2)
  await act(async () => fail(new Error('502 for a file')))
  expect(await screen.findByText('Couldn’t copy the files')).toBeInTheDocument()
})

test('what was dragged out and comes back is moved; another file is uploaded', async () => {
  const { bridge } = installApp()
  await mount()
  await dragOut('syllabus.pdf')
  await waitFor(() => expect(bridge.files.drag).toHaveBeenCalled())

  const row = screen.getByRole('button', { name: 'Week 2' })
  const dataTransfer = { types: ['Files'], files: [new File(['x'], 'syllabus.pdf')] }
  const drop = () => {
    fireEvent.dragEnter(row, { dataTransfer })
    fireEvent.dragOver(row, { dataTransfer })
    fireEvent.drop(row, { dataTransfer })
  }
  bridge.files.areCopies.mockResolvedValue(true)
  drop()
  await waitFor(() =>
    expect(moves).toEqual([expect.objectContaining({ item_ids: ['i1'], to_folder_id: 'w2' })]),
  )
  expect(uploads).toBe(0)

  bridge.files.areCopies.mockResolvedValue(false)
  drop()
  await waitFor(() => expect(uploads).toBe(1))
  expect(await screen.findByText('Uploads finished')).toBeInTheDocument()
  expect(moves).toHaveLength(1)
})

test('in a browser a file taken to the edge stays in the page', async () => {
  const error = vi.spyOn(console, 'error')
  await mount()
  await dragOut('syllabus.pdf')
  await act(async () => {
    fireEvent.pointerUp(document, { ...pointer, clientX: 0, clientY: 220 })
  })
  expect(error).not.toHaveBeenCalled()
  error.mockRestore()
})
