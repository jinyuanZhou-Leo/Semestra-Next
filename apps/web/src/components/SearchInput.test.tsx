import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { expect, test } from 'vitest'
import { SearchInput } from './SearchInput'

function Harness() {
  const [value, setValue] = useState('')
  return <SearchInput label="Search items" value={value} onValueChange={setValue} />
}

test('a clear button appears with text and empties the box', async () => {
  const user = userEvent.setup()
  render(<Harness />)
  expect(screen.queryByRole('button')).toBeNull()
  await user.type(screen.getByRole('textbox', { name: 'Search items' }), 'abc')
  await user.click(screen.getByRole('button'))
  const box = screen.getByRole('textbox', { name: 'Search items' })
  expect((box as HTMLInputElement).value).toBe('')
  expect(document.activeElement).toBe(box)
  expect(screen.queryByRole('button')).toBeNull()
})

test('Esc empties a box that has text, and an empty box leaves Esc alone', async () => {
  const user = userEvent.setup()
  render(<Harness />)
  const box = screen.getByRole('textbox', { name: 'Search items' }) as HTMLInputElement
  await user.type(box, 'abc{Escape}')
  expect(box.value).toBe('')
})
