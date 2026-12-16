import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { setFormatPreferences } from '@/lib/format-preferences'
import { WeekdayPicker } from './WeekdayPicker'

afterEach(() => setFormatPreferences({ timeFormat: 'auto', weekStart: null }))

const labels = () => screen.getAllByRole('button').map((b) => b.textContent)

test('the days follow the first day of the week', () => {
  setFormatPreferences({ timeFormat: 'auto', weekStart: 7 })
  const { unmount } = render(<WeekdayPicker value={1} onValueChange={() => {}} />)
  // English one-letter names repeat (T, S), so the short names are shown.
  expect(labels()).toEqual(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'])
  unmount()
  setFormatPreferences({ timeFormat: 'auto', weekStart: 1 })
  render(<WeekdayPicker value={1} onValueChange={() => {}} />)
  expect(labels()).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'])
  expect(screen.getByRole('button', { name: 'Monday' }).getAttribute('aria-pressed')).toBe('true')
})

test('one day: picking another day moves the choice, the picked day stays picked', async () => {
  const onValueChange = vi.fn<(day: number) => void>()
  render(<WeekdayPicker value={3} onValueChange={onValueChange} />)
  await userEvent.click(screen.getByRole('button', { name: 'Wednesday' }))
  expect(onValueChange).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Friday' }))
  expect(onValueChange).toHaveBeenCalledWith(5)
})

test('several days: days add and remove, but the last one stays', async () => {
  const onValueChange = vi.fn<(days: number[]) => void>()
  const { rerender } = render(
    <WeekdayPicker multiple value={[1, 3]} onValueChange={onValueChange} />,
  )
  await userEvent.click(screen.getByRole('button', { name: 'Friday' }))
  expect(onValueChange).toHaveBeenLastCalledWith(expect.arrayContaining([1, 3, 5]))
  await userEvent.click(screen.getByRole('button', { name: 'Monday' }))
  expect(onValueChange).toHaveBeenLastCalledWith([3])
  onValueChange.mockClear()
  rerender(<WeekdayPicker multiple value={[3]} onValueChange={onValueChange} />)
  await userEvent.click(screen.getByRole('button', { name: 'Wednesday' }))
  expect(onValueChange).not.toHaveBeenCalled()
  expect(screen.getByRole('button', { name: 'Wednesday' }).getAttribute('aria-pressed')).toBe(
    'true',
  )
})
