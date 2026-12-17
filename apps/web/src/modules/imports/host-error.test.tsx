import { act, screen } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { Overlays } from '@/app/host/Overlays'
import { renderWithRouter, server } from '@/test-utils'
import { openImport } from './launcher'
import { ImportHost } from './components/ImportHost'

// The dialog throws while `broken` (a bug in it).
const dialog = vi.hoisted(() => ({ broken: true }))
vi.mock('./components/ImportDialog', () => ({
  ImportDialog: () => {
    if (dialog.broken) throw new Error('a bug in the dialog')
    return <dialog open aria-label="Import" />
  },
}))

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
afterEach(() => {
  server.resetHandlers()
  vi.restoreAllMocks()
})
afterAll(() => server.close())

const request = { programId: 'p1', mode: 'direct', source: 'session', sessionId: 's1' } as const

test('an import dialog that throws closes, and the next import opens', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  renderWithRouter(
    <>
      <h1>Today</h1>
      <Overlays components={[ImportHost]} />
    </>,
  )

  // The import that failed is over (its caller is not left waiting); the page is still there.
  let first: Promise<unknown> = Promise.resolve()
  act(() => {
    first = openImport(request)
  })
  await expect(first).resolves.toBeNull()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(screen.getByRole('heading', { name: 'Today' })).toBeInTheDocument()

  dialog.broken = false
  act(() => void openImport(request))
  expect(await screen.findByRole('dialog', { name: 'Import' })).toBeInTheDocument()
})
