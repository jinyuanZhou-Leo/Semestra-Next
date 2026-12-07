import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { ColorPicker } from './ColorPicker'

test('a palette color, the color it follows, and a typed custom color are each saved once', async () => {
  const change = vi.fn<(value: string | null) => void>()
  const { rerender } = render(
    <ColorPicker
      label="Color"
      value="subject-3"
      onChange={change}
      inherit={{ label: 'Use subject color', color: 'red' }}
    />,
  )
  expect(screen.getByRole('radio', { name: 'Yellow' })).toBeChecked()

  await userEvent.click(screen.getByRole('radio', { name: 'Blue' }))
  expect(change).toHaveBeenLastCalledWith('subject-8')
  await userEvent.click(screen.getByRole('radio', { name: 'Use subject color' }))
  expect(change).toHaveBeenLastCalledWith(null)

  change.mockClear()
  await userEvent.click(screen.getByRole('radio', { name: 'Custom color' }))
  const hex = await screen.findByRole('textbox', { name: 'Custom color' })
  await userEvent.clear(hex)
  await userEvent.type(hex, '12ab34')
  expect(change).toHaveBeenCalledExactlyOnceWith('#12ab34')

  rerender(<ColorPicker label="Color" value="#12ab34" onChange={change} />)
  expect(screen.getByRole('radio', { name: 'Custom color' })).toBeChecked()
})

test('looking at the custom color panel and closing it keeps the color', async () => {
  const change = vi.fn<(value: string | null) => void>()
  render(<ColorPicker label="Color" value="subject-3" onChange={change} />)

  await userEvent.click(screen.getByRole('radio', { name: 'Custom color' }))
  await screen.findByRole('textbox', { name: 'Custom color' })
  await userEvent.keyboard('{Escape}')
  expect(change).not.toHaveBeenCalled()
})

test('the custom color is one control: choosing it opens its panel', async () => {
  render(
    <ColorPicker
      label="Color"
      value="#12ab34"
      onChange={vi.fn<(value: string | null) => void>()}
    />,
  )

  expect(screen.queryByRole('button', { name: /custom color/i })).not.toBeInTheDocument()
  await userEvent.click(screen.getByRole('radio', { name: 'Custom color' }))
  expect(await screen.findByRole('textbox', { name: 'Custom color' })).toHaveValue('#12ab34')
})
