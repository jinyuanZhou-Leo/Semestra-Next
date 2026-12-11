import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { expect, test } from 'vitest'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/dialog'
import { SearchInput } from './SearchInput'

function Harness() {
  const [value, setValue] = useState('')
  return <SearchInput label="Search items" value={value} onValueChange={setValue} />
}

test('a clear button appears with text and empties the box', async () => {
  const user = userEvent.setup()
  render(<Harness />)
  expect(screen.queryByRole('button')).toBeNull()
  await user.type(screen.getByRole('searchbox', { name: 'Search items' }), 'abc')
  await user.click(screen.getByRole('button'))
  const box = screen.getByRole('searchbox', { name: 'Search items' })
  expect((box as HTMLInputElement).value).toBe('')
  expect(document.activeElement).toBe(box)
  expect(screen.queryByRole('button')).toBeNull()
})

test('inside a dialog, Esc empties a box with text and leaves the dialog open; Esc again closes it', async () => {
  const user = userEvent.setup()
  render(
    <Dialog defaultOpen>
      <DialogContent>
        <DialogTitle>Pick</DialogTitle>
        <DialogDescription>Search and pick</DialogDescription>
        <Harness />
      </DialogContent>
    </Dialog>,
  )
  const box = screen.getByRole('searchbox', { name: 'Search items' }) as HTMLInputElement
  await user.type(box, 'abc')

  await user.keyboard('{Escape}')
  expect(box.value).toBe('')
  expect(screen.getByRole('dialog')).toBeInTheDocument()

  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})
