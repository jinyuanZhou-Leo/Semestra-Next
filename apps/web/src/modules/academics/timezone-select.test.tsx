import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { expect, test, vi } from 'vitest'
import { LocaleProvider } from '@/app/locale'
import { TimezoneSelect } from './components/TimezoneSelect'

function Picker() {
  const [value, setValue] = useState('Asia/Kolkata')
  return <TimezoneSelect aria-label="Time zone" value={value} onChange={setValue} />
}

test('the list of every zone is built when it first opens, not when the box is drawn', async () => {
  const zones = vi.spyOn(Intl, 'supportedValuesOf')
  render(
    <LocaleProvider>
      <Picker />
    </LocaleProvider>,
  )
  const box = screen.getByRole('combobox', { name: 'Time zone' })
  expect(box).toHaveValue('Kolkata (UTC+5:30)')
  expect(zones).not.toHaveBeenCalled()

  await userEvent.click(box)
  await userEvent.clear(box)
  await userEvent.type(box, 'tokyo')
  await userEvent.click(await screen.findByRole('option', { name: /Tokyo/ }))
  expect(zones).toHaveBeenCalled()
  expect(box).toHaveValue('Tokyo (UTC+9)')
})
