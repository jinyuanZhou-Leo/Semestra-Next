import { expect, test } from 'vitest'
import { viewerOf } from './viewer'

const pdf = {
  kind: 'file' as const,
  mime_type: 'application/pdf',
  doc_status: 'ready' as const,
  source_kind: null,
  stored: true,
  page_count: 3,
}
const remote = { ...pdf, source_kind: 'lms' as const, stored: false }
const picture = { ...pdf, mime_type: 'image/png', doc_status: 'none' as const }

test('an original that fails leaves nothing waiting for it, and one offline falls back to its text', () => {
  expect(viewerOf(pdf, 'original')).toMatchObject({
    body: 'pdf',
    sidebar: 'thumbnails',
    zoom: true,
  })
  // Its own error shows; no thumbnails, find or zoom for pages that won't come.
  expect(viewerOf(pdf, 'original', { failed: true })).toMatchObject({
    body: 'pdf',
    sidebar: null,
    find: null,
    zoom: false,
    notice: null,
  })
  // Its source can't be reached: the text read from it, under a notice.
  expect(viewerOf(remote, 'original', { failed: true })).toMatchObject({
    body: 'pages',
    sidebar: 'outline',
    find: 'pages',
    notice: 'unreachable',
  })
  expect(viewerOf({ ...remote, doc_status: 'none' }, 'original', { failed: true })).toMatchObject({
    body: 'none',
    notice: 'unreachable',
  })
  expect(viewerOf(picture, 'original', { failed: true })).toMatchObject({
    body: 'image',
    zoom: false,
  })
  expect(
    viewerOf({ ...picture, source_kind: 'lms' as const, stored: false }, 'original', {
      failed: true,
    }),
  ).toMatchObject({ body: 'none', zoom: false, notice: 'unreachable' })
})
