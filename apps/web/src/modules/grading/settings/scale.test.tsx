import type { GradingScale, ScalePreset } from '@semestra/api-client'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { expect, test } from 'vitest'
import { API, renderWithRouter, server } from '@/test-utils'
import ScalePresetSummary from '../extensions/SetupSummary'
import { ProgramGradingSection } from './ProgramGradingSection'

const UOFT: ScalePreset = {
  id: 'uoft_4_0',
  max_points: 4,
  bands: [
    { min: 85, max: 100, points: 4, letter: 'A' },
    { min: 0, max: 84, points: 0, letter: 'F' },
  ],
}
const US: ScalePreset = {
  id: 'us_4_0',
  max_points: 4,
  bands: [
    { min: 93, max: 100, points: 4, letter: 'A' },
    { min: 0, max: 92, points: 0, letter: 'F' },
  ],
}
const CUSTOM: ScalePreset = {
  id: 'custom',
  max_points: 4,
  bands: [{ min: 0, max: 100, points: 0, letter: null }],
}

const scaleOf = (preset: ScalePreset): GradingScale => ({
  program_id: 'p1',
  bands: preset.bands,
  max_points: preset.max_points,
  year_course_attribution: 'end_term',
  default_forecast_model: 'auto',
  default_categories: [],
  hide_grades: false,
  round_before_lookup: true,
  updated_at: '2026-10-23T00:00:00Z',
})

/** A Program on the US table, with the server keeping whatever table is PUT. */
function serve(start: Partial<GradingScale> = {}) {
  let scale = { ...scaleOf(US), ...start }
  const puts: unknown[] = []
  server.use(
    http.get(`${API}/grading/scale-presets`, () =>
      HttpResponse.json({ items: [UOFT, US, CUSTOM] }),
    ),
    http.get(`${API}/programs/p1/grading-scale`, () => HttpResponse.json(scale)),
    // The section's namespace form ("count courses in progress"): nothing to set here.
    http.get(`${API}/me/settings-schemas`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/me/settings/grading`, () =>
      HttpResponse.json({
        namespace: 'grading',
        scope_type: 'program',
        scope_id: 'p1',
        values: {},
        sources: {},
        inherited: {},
      }),
    ),
    http.put(`${API}/programs/p1/grading-scale`, async ({ request }) => {
      const body = (await request.json()) as Partial<GradingScale>
      puts.push(body)
      scale = { ...scale, ...body }
      return HttpResponse.json(scale)
    }),
  )
  return puts
}

test('the preset picker shows the table in use and switches it after a confirmation', async () => {
  const puts = serve()
  const user = userEvent.setup()
  renderWithRouter(<ProgramGradingSection scope={{ kind: 'program', programId: 'p1' }} />)

  const picker = await screen.findByRole('combobox', { name: 'Preset' })
  await waitFor(() => expect(picker).toHaveTextContent('US letter grades (4.0)'))

  // Cancelling keeps the table and the picker as they were.
  await user.click(picker)
  await user.click(await screen.findByRole('option', { name: /University of Toronto/ }))
  let dialog = await screen.findByRole('alertdialog')
  await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
  expect(picker).toHaveTextContent('US letter grades (4.0)')
  expect(puts).toEqual([])

  await user.click(picker)
  await user.click(await screen.findByRole('option', { name: /University of Toronto/ }))
  dialog = await screen.findByRole('alertdialog')
  expect(dialog).toHaveTextContent('Switch to University of Toronto (4.0)?')
  await user.click(within(dialog).getByRole('button', { name: 'Switch table' }))

  await waitFor(() => expect(puts).toEqual([{ bands: UOFT.bands, max_points: 4 }]))
  await waitFor(() =>
    expect(screen.getByRole('combobox', { name: 'Preset' })).toHaveTextContent(
      'University of Toronto (4.0)',
    ),
  )
  expect(await screen.findByRole('cell', { name: '85–100%' })).toBeInTheDocument()
})

test('the table is edited in a dialog and saved as a whole; an edited table shows as Custom', async () => {
  const puts = serve()
  const user = userEvent.setup()
  renderWithRouter(<ProgramGradingSection scope={{ kind: 'program', programId: 'p1' }} />)

  const picker = await screen.findByRole('combobox', { name: 'Preset' })
  await waitFor(() => expect(picker).toHaveTextContent('US letter grades (4.0)'))
  // The table in the settings is read-only: no inputs, nothing to remove row by row.
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument()

  await user.click(screen.getByRole('button', { name: 'Edit table' }))
  let dialog = await screen.findByRole('dialog')
  const save = within(dialog).getByRole('button', { name: 'Save' })
  // Nothing to save until something changes; an emptied cell is marked once it is left.
  expect(save).toBeDisabled()
  const top = within(dialog).getByRole('textbox', { name: 'Band 2: From (%)' })
  await user.clear(top)
  await user.tab()
  expect(top).toHaveAttribute('aria-invalid', 'true')
  expect(save).toBeDisabled()
  await user.type(top, '90')
  expect(top).not.toHaveAttribute('aria-invalid')
  expect(puts).toEqual([])
  await user.click(within(dialog).getByRole('button', { name: 'Save' }))

  await waitFor(() => expect(puts).toHaveLength(1))
  expect(puts[0]).toMatchObject({ bands: [{ min: 0 }, { min: 90 }], max_points: 4 })
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  await waitFor(() => expect(picker).toHaveTextContent('Custom'))
  await user.click(picker)
  expect(await screen.findByRole('option', { name: /^Custom/ })).toHaveAttribute(
    'aria-disabled',
    'true',
  )
  expect(screen.getByRole('option', { name: /Blank table/ })).not.toHaveAttribute(
    'aria-disabled',
    'true',
  )
  await user.keyboard('{Escape}')

  // Cancelling asks before dropping the changes, then changes nothing; it opens on the saved table.
  await user.click(screen.getByRole('button', { name: 'Edit table' }))
  dialog = await screen.findByRole('dialog')
  const again = within(dialog).getByRole('textbox', { name: 'Band 2: From (%)' })
  expect(again).toHaveValue('90')
  await user.clear(again)
  await user.type(again, '80')
  await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
  const discard = await screen.findByRole('alertdialog', { name: 'Discard changes to the table?' })
  await user.click(within(discard).getByRole('button', { name: 'Discard' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(puts).toHaveLength(1)
  expect(screen.getByRole('cell', { name: '90–100%' })).toBeInTheDocument()
})

test("the end of onboarding names the Program's own table", async () => {
  serve()
  const first = renderWithRouter(<ScalePresetSummary programId="p1" />)
  expect(await screen.findByText('· US letter grades (4.0)')).toBeInTheDocument()
  first.unmount()

  server.use(
    http.get(`${API}/programs/p1/grading-scale`, () =>
      HttpResponse.json({ ...scaleOf(US), max_points: 5 }),
    ),
  )
  renderWithRouter(<ScalePresetSummary programId="p1" />)
  expect(await screen.findByText('· Custom')).toBeInTheDocument()
})

/** The section with a button that leaves it and opens it again, as switching groups does. */
function Reopened() {
  const [shown, setShown] = useState(true)
  return (
    <>
      <button type="button" onClick={() => setShown((now) => !now)}>
        {shown ? 'Leave' : 'Return'}
      </button>
      {shown ? <ProgramGradingSection scope={{ kind: 'program', programId: 'p1' }} /> : null}
    </>
  )
}

const CATEGORIES = [
  { key: 'quiz', name: 'Quiz', color: 'subject-1' },
  { key: 'exam', name: 'Exam', color: 'subject-2' },
]

test('the section opened again while its change is being saved starts from the change', async () => {
  const puts = serve({ default_categories: CATEGORIES })
  let release: () => void = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  server.use(http.put(`${API}/programs/p1/grading-scale`, () => held.then(() => undefined)))
  const user = userEvent.setup()
  renderWithRouter(<Reopened />)
  await user.click(await screen.findByRole('button', { name: 'Add category' }))
  const dialog = await screen.findByRole('dialog')
  await user.type(within(dialog).getByRole('textbox'), 'Lab')
  await user.keyboard('{Enter}')
  await screen.findByDisplayValue('Lab')
  await user.click(screen.getByRole('button', { name: 'Leave' }))
  await user.click(screen.getByRole('button', { name: 'Return' }))

  const name = await screen.findByDisplayValue('Quiz')
  expect(screen.getByDisplayValue('Lab')).toBeInTheDocument()
  release()
  await user.type(name, 'zes')
  await waitFor(() =>
    expect(puts.at(-1)).toMatchObject({
      default_categories: [{ name: 'Quizzes' }, { name: 'Exam' }, { name: 'Lab' }],
    }),
  )
})

test('a default category without a name does not hold back changes to the others', async () => {
  const puts = serve({ default_categories: CATEGORIES })
  const user = userEvent.setup()
  renderWithRouter(<ProgramGradingSection scope={{ kind: 'program', programId: 'p1' }} />)
  await user.clear(await screen.findByDisplayValue('Quiz'))
  await user.type(screen.getByDisplayValue('Exam'), 's')
  await waitFor(() =>
    expect(puts.at(-1)).toMatchObject({
      default_categories: [{ name: 'Quiz' }, { name: 'Exams' }],
    }),
  )
})
