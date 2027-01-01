import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { CardSettingsDialog } from '@/app/board/CardSettingsDialog'
import type { ModuleManifest as AppModule } from '@/app/extensions'
import counter from '@/modules/plugin-counter/manifest'
import { renderWithRouter } from '@/test-utils'
import pomodoro from './manifest'

/** The card settings dialog, as the board opens it for a card of `module`. */
function open(module: Pick<AppModule, 'cards'>, stored: unknown = {}) {
  const onSubmit = vi.fn<(value: unknown) => void>()
  renderWithRouter(
    <CardSettingsDialog
      card={module.cards![0]!}
      scope={{ kind: 'program', programId: 'p1' }}
      stored={stored}
      open
      onOpenChange={() => {}}
      onSubmit={onSubmit}
    />,
  )
  return onSubmit
}

const box = (name: string) => screen.findByRole('spinbutton', { name })

async function retype(name: string, text: string) {
  const input = await box(name)
  await userEvent.clear(input)
  await userEvent.type(input, text)
  return input
}

const save = () => userEvent.click(screen.getByRole('button', { name: 'Save' }))

test('a number of a card setting can be deleted and typed again', async () => {
  const onSubmit = open(pomodoro)
  expect(await retype('Focus length (minutes)', '45')).toHaveValue(45)
  // "1" on its own is below the smallest allowed, on the way to "10".
  expect(await retype('Focus sessions before a long break', '10')).toHaveValue(10)
  await save()
  await waitFor(() =>
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ focus_min: 45, long_break_every: 10 }),
    ),
  )
})

test('a number out of range stops the save instead of saving what was typed before it', async () => {
  const onSubmit = open(pomodoro)
  const focus = await retype('Focus length (minutes)', '200')
  expect(focus).toBeInvalid()
  await save()
  expect(onSubmit).not.toHaveBeenCalled()
  expect(focus).toHaveFocus()
})

test('a number typed digit by digit does not pull the count down on the way', async () => {
  const onSubmit = open(counter, { value: 8 })
  await retype('Maximum', '20')
  await save()
  await waitFor(() =>
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ max: 20, value: 8 })),
  )
})
