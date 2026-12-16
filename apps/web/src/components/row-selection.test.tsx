import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { memo, useState } from 'react'
import { describe, expect, it } from 'vitest'
import { countRenders } from '@/test-render-count'
import {
  RowSelectionContext,
  SelectAllCheckbox,
  SelectCheckbox,
  useRowSelected,
  useRowSelection,
} from './row-selection'
import { SelectionToolbar } from './SelectionToolbar'

const Row = memo(function Row({ id }: { id: string }) {
  const selected = useRowSelected(id)
  return (
    <li data-selected={selected || undefined}>
      <SelectCheckbox ids={[id]} label={`Select ${id}`} />
    </li>
  )
})

function List({ ids }: { ids: readonly string[] }) {
  const [filter, setFilter] = useState('')
  const shown = ids.filter((id) => id.includes(filter))
  const selection = useRowSelection(shown)
  const [ran, setRan] = useState<readonly string[]>([])
  return (
    <RowSelectionContext value={selection}>
      <SelectionToolbar
        countLabel={(count) => `${count} selected`}
        label="Actions"
        actions={<button onClick={() => setRan(selection.selected())}>Run</button>}
      >
        <input aria-label="Filter" value={filter} onChange={(e) => setFilter(e.target.value)} />
      </SelectionToolbar>
      <SelectAllCheckbox label="Select all" />
      <ul>
        {shown.map((id) => (
          <Row key={id} id={id} />
        ))}
      </ul>
      <output>{ran.join(',')}</output>
    </RowSelectionContext>
  )
}

const IDS = ['a1', 'a2', 'b1', 'b2']

describe('row selection', () => {
  it('checking a row renders that row and the checkboxes that changed, not the list', async () => {
    const user = userEvent.setup()
    render(<List ids={IDS} />)
    const renders = await countRenders(() => user.click(screen.getByLabelText('Select a1')))
    expect(screen.getByLabelText('Select a1')).toBeChecked()
    expect(renders.get('List')).toBe(0)
    expect(renders.get('Row')).toBe(1)
    // The row's box and the header's; the toolbar shows the count.
    expect(renders.get('SelectCheckbox')).toBe(2)
    expect(renders.get('SelectionToolbar')).toBe(1)
    expect(screen.getByText('1 selected')).toBeInTheDocument()
  })

  it('will not count a component that is not on the page as not rendering', async () => {
    const user = userEvent.setup()
    render(<List ids={IDS} />)
    const renders = await countRenders(() => user.click(screen.getByLabelText('Select a1')))
    expect(() => renders.get('Lsit')).toThrow('No component named Lsit')
  })

  it('counts and acts on the rows on screen only, and keeps a hidden row checked', async () => {
    const user = userEvent.setup()
    render(<List ids={IDS} />)
    await user.click(screen.getByLabelText('Select all'))
    expect(screen.getByText('4 selected')).toBeInTheDocument()
    await user.type(screen.getByLabelText('Filter'), 'b')
    expect(screen.getByText('2 selected')).toBeInTheDocument()
    expect(screen.getByLabelText('Select all')).toBeChecked()
    await user.click(screen.getByRole('button', { name: 'Run' }))
    expect(screen.getByRole('status')).toHaveTextContent('b1,b2')
    await user.clear(screen.getByLabelText('Filter'))
    expect(screen.getByLabelText('Select a1')).toBeChecked()
    expect(screen.getByText('4 selected')).toBeInTheDocument()
  })
})
