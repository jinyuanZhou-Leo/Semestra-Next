import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ItemOut } from '@semestra/api-client'
import { http, HttpResponse } from 'msw'
import { Suspense } from 'react'
import { expect, test, vi } from 'vitest'
import { PreviewHereContext } from '@/modules/files/preview-here'
import { API, renderWithRouter, server } from '@/test-utils'
import type { Citation } from '../stream'
import { Markdown } from './Markdown'

const NONE = new Map<string, Citation>()

async function show(text: string, citations: ReadonlyMap<string, Citation> = NONE) {
  const view = renderWithRouter(
    <Suspense fallback={<p>loading</p>}>
      <div data-testid="answer">
        <Markdown text={text} citations={citations} />
      </div>
    </Suspense>,
  )
  // The renderer is its own chunk; the first test waits for it to load.
  const answer = await screen.findByTestId('answer', {}, { timeout: 10_000 })
  return { ...view, answer }
}

test('a citation marker becomes a numbered badge named after its source', async () => {
  const citations = new Map([['f1', { id: 'f1', title: 'Syllabus.pdf', snippet: 'Final 40%' }]])
  await show('The final is worth 40% [[cite:f1]].', citations)
  expect(await screen.findByRole('button', { name: 'Syllabus.pdf' })).toHaveTextContent('1')
})

test('a link to a page of the app stays in the app', async () => {
  await show('See [your grades](/courses/1).')
  await userEvent.click(await screen.findByRole('link', { name: 'your grades' }))
  // The test router knows only `/`, so arriving anywhere else shows its marker.
  expect(await screen.findByTestId('not-found')).toBeInTheDocument()
})

test('a web link opens in a new tab without a referrer', async () => {
  await show('Read [the docs](https://example.com/docs).')
  const link = await screen.findByRole('link', { name: 'the docs' })
  expect(link).toHaveAttribute('href', 'https://example.com/docs')
  expect(link).toHaveAttribute('target', '_blank')
  expect(link).toHaveAttribute('rel', 'noreferrer')
})

test('HTML in an answer shows as text and runs nothing', async () => {
  const { answer } = await show(
    'Hi <script>alert(1)</script> <img src=x onerror="alert(1)"> [x](javascript:alert(1))',
  )
  expect(answer.querySelector('script')).toBeNull()
  expect(answer.querySelector('[onerror]')).toBeNull()
  expect(answer.querySelector('img')).toBeNull()
  expect(answer.querySelector('a[href^="javascript"]')).toBeNull()
  expect(answer).toHaveTextContent('<img src=x')
})

test('a link the renderer refuses keeps its text, with no note in English', async () => {
  const { answer } = await show('Open [notes](notes.pdf) now.')
  expect(answer).toHaveTextContent('Open notes now.')
  expect(answer).not.toHaveTextContent('blocked')
})

test('only images from the app load; others become a link named by their description', async () => {
  const { answer } = await show('![chart](/api/files/1/raw) ![grades](https://evil.example/p.png)')
  expect(answer.querySelector('img[src="/api/files/1/raw"]')).not.toBeNull()
  expect(answer.querySelector('img[src^="https://evil"]')).toBeNull()
  expect(screen.getByRole('link', { name: 'grades' })).toHaveAttribute(
    'href',
    'https://evil.example/p.png',
  )
})

test('a formula between single dollar signs is drawn', async () => {
  const { answer } = await show('The total is $T = \\sum_i h_i$ hours.')
  expect(answer.querySelector('.katex')).not.toBeNull()
})

test('prices with a dollar sign stay text', async () => {
  const { answer } = await show('The book costs $5 and the course pack $10.')
  expect(answer.querySelector('.katex')).toBeNull()
  expect(answer).toHaveTextContent('costs $5 and the course pack $10.')
})

test('the badge of a file in the open preview turns that preview to the cited page', async () => {
  const open = vi.fn<(page: number) => void>()
  const citations = new Map([['f1:p3-4', { id: 'f1:p3-4', title: 'Notes.pdf' }]])
  // Pressing the badge also opens its card, which names the cited pages in the file's own unit.
  server.use(
    http.get(`${API}/files/f1`, () =>
      HttpResponse.json({ id: 'f1', mime_type: 'application/pdf' } as ItemOut),
    ),
  )
  renderWithRouter(
    <PreviewHereContext value={{ itemId: 'f1', open }}>
      <Suspense fallback={<p>loading</p>}>
        <Markdown text="Quoted [[cite:f1:p3-4]]." citations={citations} />
      </Suspense>
    </PreviewHereContext>,
  )
  await userEvent.click(await screen.findByRole('button', { name: 'Notes.pdf' }))
  expect(open.mock.calls[0]?.[0]).toBe(3)
  // Waited for, so the file's read ends inside this test.
  expect(await screen.findByText('pp. 3–4')).toBeInTheDocument()
})

test('code blocks and tables carry the markup the answer styles reach for', async () => {
  const { answer } = await show('```js\nlet a = 1\n```\n\n| a | b |\n| - | - |\n| 1 | 2 |')
  const names = ['code-block', 'code-block-header', 'code-block-body', 'table-wrapper']
  const missing = names.filter((name) => !answer.querySelector(`[data-streamdown="${name}"]`))
  expect(missing).toEqual([])
})

test('a table scrolls in the app scroll area, not in a native scroll box', async () => {
  const { answer } = await show('| a | b |\n| - | - |\n| 1 | 2 |')
  const wrapper = answer.querySelector('[data-streamdown="table-wrapper"]')!
  const area = wrapper.querySelector('[data-slot="scroll-area"]')
  expect(area?.querySelector('table')).not.toBeNull()
  expect(wrapper.querySelectorAll('[class*="overflow-"]')).toHaveLength(0)
})

test('quoted words in the source card are one run of text with their formulas drawn', async () => {
  const citations = new Map([
    [
      'f1',
      {
        id: 'f1',
        title: 'Notes.pdf',
        snippet: '# Residues\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\nWe have $x^2$.',
      },
    ],
  ])
  await show('Quoted [[cite:f1]].', citations)
  await userEvent.hover(await screen.findByRole('button', { name: 'Notes.pdf' }))
  const card = (await screen.findByText('Notes.pdf', { selector: 'div' })).parentElement!
  expect(card.querySelector('h1, table')).toBeNull()
  expect(card.querySelector('.katex')).not.toBeNull()
  expect(card).toHaveTextContent('Residues')
})
