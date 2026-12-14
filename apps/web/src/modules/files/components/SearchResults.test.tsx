import { render, screen } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { SearchResults } from './SearchResults'

test('a passage in the results is a full-width row inside a clipping frame', () => {
  const hit = {
    citation_id: 'i1:p2-2',
    item_id: 'i1',
    course_id: 'c1',
    display_name: 'Lecture 1.pdf',
    page_from: 2,
    page_to: 2,
    heading_path: [],
    snippet: 'the <mark>limit</mark> of a sequence',
  }
  render(
    <SearchResults
      needle="limit"
      folderMatches={[]}
      nameMatches={[]}
      hits={[hit] as never}
      loading={false}
      pendingNames={[]}
      onOpenFolder={vi.fn<() => void>()}
      onOpenItem={vi.fn<() => void>()}
      onOpenHit={vi.fn<() => void>()}
      onClear={vi.fn<() => void>()}
    />,
  )
  const row = screen.getByRole('button', { name: /Lecture 1\.pdf/ })
  // The row's own corners would show as a pill when it is tinted; the frame rounds the ends.
  expect(row).toHaveClass('rounded-none', 'hover:bg-muted/50')
  expect(row.closest('[data-slot=item-group]')).toHaveClass('overflow-hidden')
})
