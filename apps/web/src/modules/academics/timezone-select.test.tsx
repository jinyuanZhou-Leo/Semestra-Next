import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { expect, test } from 'vitest'
import { LocaleProvider } from '@/app/locale'
import { TimezoneSelect } from './components/TimezoneSelect'

function Picker() {
  const [value, setValue] = useState('Asia/Kolkata')
  return <TimezoneSelect aria-label="Time zone" value={value} onChange={setValue} />
}

test('a zone can be picked by city, and another one after it', async () => {
  render(
    <LocaleProvider>
      <Picker />
    </LocaleProvider>,
  )
  const box = screen.getByRole('combobox', { name: 'Time zone' })
  expect(box).toHaveValue('Kolkata (UTC+5:30)')

  await userEvent.click(box)
  await userEvent.clear(box)
  await userEvent.type(box, 'tokyo')
  await userEvent.click(await screen.findByRole('option', { name: /Tokyo/ }))
  expect(box).toHaveValue('Tokyo (UTC+9)')

  await userEvent.click(box)
  await userEvent.clear(box)
  await userEvent.type(box, 'singapore')
  await userEvent.click(await screen.findByRole('option', { name: /Singapore/ }))
  expect(box).toHaveValue('Singapore (UTC+8)')
})
