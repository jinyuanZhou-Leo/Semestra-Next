import type { AgentCallOut } from '@semestra/api-client'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { EditForm } from './EditForm'
import { ProposalChanges } from './ProposalCard'

function proposal(
  preview: Record<string, unknown>,
  effect: AgentCallOut['effect'] = 'write',
): AgentCallOut {
  return {
    id: 'pr1',
    session_id: 's1',
    message_id: 'a1',
    position: 0,
    call_id: 'call1',
    capability: 'tasks.item.update',
    card: true,
    write: true,
    changed: false,
    citations: [],
    effect,
    args: {},
    input_schema: { properties: {} },
    preview,
    status: 'pending',
    result: null,
    error_code: null,
    created_at: '2026-10-20T12:00:00Z',
    decided_at: null,
    executed_at: null,
  }
}

function rows(): string[] {
  return screen.getAllByRole('definition').map((dd) => dd.textContent ?? '')
}

test('a cleared value says so, and an empty list or folder by its own name', () => {
  render(
    <ProposalChanges
      proposal={proposal({
        changes: [
          {
            field: 'list',
            before: 'Errands',
            after: null,
            shown: {
              before: { k: 'text', v: 'Errands' },
              after: { k: 'word', key: 'tasks_view_inbox' },
            },
          },
          {
            field: 'folder',
            before: 'Slides',
            after: null,
            shown: {
              before: { k: 'text', v: 'Slides' },
              after: { k: 'word', key: 'assistant_value_root_folder' },
            },
          },
          {
            field: 'final_override_percentage',
            before: 85,
            after: null,
            shown: {
              before: { k: 'text', v: '85' },
              after: { k: 'word', key: 'assistant_value_cleared' },
            },
          },
          {
            field: 'exception',
            before: 'cancelled',
            after: null,
            shown: {
              before: { k: 'word', key: 'schedule_exception_cancelled', v: 'cancelled' },
              after: { k: 'word', key: 'assistant_value_as_scheduled' },
            },
          },
        ],
      })}
    />,
  )
  expect(rows()).toEqual([
    'ErrandsUnsorted',
    'SlidesCourse files (no folder)',
    '85Cleared',
    'CancelledAs scheduled',
  ])
  expect(screen.getByText('Final grade (%)')).toBeInTheDocument()
})

test('a shortened list says how many more there are; a card kind reads as its title', () => {
  render(
    <ProposalChanges
      proposal={proposal({
        changes: [
          {
            field: 'lms_assignments',
            after: ['Lab 1', 'Lab 2'],
            count: 12,
            shown: {
              after: {
                k: 'list',
                items: [
                  { k: 'text', v: 'Lab 1' },
                  { k: 'text', v: 'Lab 2' },
                ],
                more: 10,
              },
            },
          },
          {
            field: 'card',
            after: 'sticky.note',
            shown: { after: { k: 'error', code: 'sticky.note' } },
          },
          {
            field: 'type',
            after: 'task',
            shown: { after: { k: 'word', key: 'imports_type_task', v: 'task' } },
          },
        ],
      })}
    />,
  )
  const [listed, card, kind] = rows()
  expect(listed).toBe('Lab 1, Lab 2 and 10 more')
  expect(card).not.toBe('sticky.note')
  expect(kind).toBe('Task')
})

test('a course leaving a term says what of its schedule goes with it', () => {
  render(
    <ProposalChanges
      proposal={proposal({
        changes: [
          {
            field: 'term_usage',
            after: [
              { kind: 'schedule.sections', count: 2 },
              { kind: 'schedule.meetings', count: 1 },
            ],
            shown: {
              after: {
                k: 'usage',
                items: [
                  { kind: 'schedule.sections', count: 2 },
                  { kind: 'schedule.meetings', count: 1 },
                ],
              },
            },
          },
        ],
      })}
    />,
  )
  expect(rows()).toEqual(['2 sections and 1 class time'])
})

test('what a delete removes is struck through, without "cleared" after it', () => {
  render(
    <ProposalChanges
      proposal={proposal(
        {
          changes: [
            {
              field: 'courses',
              before: ['APS105H1'],
              after: null,
              count: 1,
              shown: {
                before: { k: 'list', items: [{ k: 'text', v: 'APS105H1' }] },
                after: { k: 'word', key: 'assistant_value_cleared' },
              },
            },
          ],
        },
        'destructive',
      )}
    />,
  )
  expect(rows()).toEqual(['APS105H1'])
  expect(screen.getByText('APS105H1')).toHaveClass('line-through')
})

test('rows named by their data (a folder) show that name, one row each', () => {
  render(
    <ProposalChanges
      proposal={proposal({
        changes: [
          {
            field: 'folder',
            label: 'Lectures',
            after: ['Lecture 3.pdf', 'Lecture 4.pdf'],
            count: 2,
            shown: {
              after: {
                k: 'list',
                items: [
                  { k: 'text', v: 'Lecture 3.pdf' },
                  { k: 'text', v: 'Lecture 4.pdf' },
                ],
              },
            },
          },
          {
            field: 'folder',
            label: 'Past exams',
            after: ['Midterm 2023.pdf'],
            count: 1,
            shown: { after: { k: 'list', items: [{ k: 'text', v: 'Midterm 2023.pdf' }] } },
          },
        ],
      })}
    />,
  )
  const terms = screen.getAllByRole('term').map((dt) => dt.textContent)
  expect(terms).toEqual(['Lectures', 'Past exams'])
  expect(rows()).toEqual(['Lecture 3.pdf, Lecture 4.pdf', 'Midterm 2023.pdf'])
})

test('a routine given full access says so in red, with what it means', () => {
  render(
    <ProposalChanges
      proposal={proposal({
        changes: [
          {
            field: 'permission',
            before: 'read',
            after: 'all',
            shown: { before: { k: 'text', v: 'read' }, after: { k: 'text', v: 'all' } },
          },
        ],
      })}
    />,
  )
  expect(rows()).toEqual(['Read onlyFull access'])
  expect(screen.getByText('Full access')).toHaveClass('text-destructive')
  expect(screen.getByText(/can change and delete your data without asking/)).toBeInTheDocument()
})

test('new records are rows: name, then what each says, its times one per line', () => {
  render(
    <ProposalChanges
      proposal={proposal({
        changes: [
          {
            field: 'sections',
            after: [
              {
                type_code: 'LEC',
                section_code: 'LEC0101',
                instructor: 'B. Wang',
                meetings: [
                  { weekday: 2, start_time: '17:00', end_time: '18:00', location: 'SF 1101' },
                ],
              },
            ],
            shown: {
              after: {
                k: 'records',
                records: [
                  {
                    k: 'record',
                    name: 'LEC0101',
                    parts: [{ label: 'instructor', v: { k: 'text', v: 'B. Wang' } }],
                    lists: [
                      {
                        field: 'meetings',
                        records: [
                          {
                            k: 'record',
                            name: '',
                            parts: [
                              { v: { k: 'weekly', weekday: 2, from: '17:00', to: '18:00' } },
                              { v: { k: 'text', v: 'SF 1101' } },
                            ],
                            lists: [],
                          },
                        ],
                      },
                    ],
                  },
                ],
                count: 1,
              },
            },
          },
        ],
      })}
    />,
  )
  // "LEC" is part of "LEC0101": the row is named once.
  expect(screen.getByRole('listitem')).toHaveTextContent(
    /^LEC0101Instructor B\. WangTue 5:00\sPM–6:00\sPM\s·\sSF 1101$/u,
  )
})

test('a task to create shows its priority as marks and its due moment as one', () => {
  render(
    <ProposalChanges
      proposal={proposal({
        changes: [
          {
            field: 'items',
            after: [
              { title: 'Lab report', due_date: '2026-12-09', due_time: '23:59', priority: 'high' },
            ],
            shown: {
              after: {
                k: 'records',
                records: [
                  {
                    k: 'record',
                    name: 'Lab report',
                    parts: [
                      { label: 'due_at', v: { k: 'day_time', date: '2026-12-09', time: '23:59' } },
                      {
                        label: 'priority',
                        v: { k: 'word', key: 'tasks_priority_mark_high', v: 'high' },
                      },
                    ],
                    lists: [],
                  },
                ],
                count: 1,
              },
            },
          },
        ],
      })}
    />,
  )
  const row = screen.getByRole('listitem')
  expect(row).toHaveTextContent('Lab report')
  expect(row).toHaveTextContent('Priority !!!')
  expect(row).toHaveTextContent(/Due Dec 9, 2026 11:59\s?PM/u)
})

test('an event to create reads its start and end as one range', () => {
  render(
    <ProposalChanges
      proposal={proposal({
        changes: [
          {
            field: 'events',
            after: [
              {
                title: 'Review session',
                start_at: '2026-12-05T17:00:00',
                end_at: '2026-12-05T18:00:00',
              },
            ],
            shown: {
              after: {
                k: 'records',
                records: [
                  {
                    k: 'record',
                    name: 'Review session',
                    parts: [
                      {
                        v: { k: 'moments', from: '2026-12-05T17:00:00', to: '2026-12-05T18:00:00' },
                      },
                    ],
                    lists: [],
                  },
                ],
                count: 1,
              },
            },
          },
        ],
      })}
    />,
  )
  const row = screen.getByRole('listitem')
  expect(row).toHaveTextContent(/Review sessionDec 5, 2026, 5:00\s–\s6:00\sPM$/u)
})

test('the edit form offers the choices the server words', async () => {
  const submitted: Record<string, unknown>[] = []
  const mark = (level: string) =>
    ({ k: 'word', key: `tasks_priority_mark_${level}`, v: level }) as const
  render(
    <EditForm
      proposal={{
        ...proposal({}),
        args: { priority: 'high' },
        input_schema: {
          properties: {
            priority: {
              enum: ['none', 'low', 'medium', 'high'],
              type: 'string',
              'x-options': [
                { v: 'none', shown: { k: 'word', key: 'tasks_priority_none_short', v: 'none' } },
                { v: 'low', shown: mark('low') },
                { v: 'medium', shown: mark('medium') },
                { v: 'high', shown: mark('high') },
              ],
            },
          },
        },
      }}
      onSubmit={(args) => submitted.push(args)}
      onCancel={() => {}}
      disabled={false}
    />,
  )
  const select = screen.getByRole('combobox', { name: 'Priority' })
  expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
    'None',
    '!',
    '!!',
    '!!!',
  ])
  expect(select).toHaveValue('high')
  await userEvent.selectOptions(select, 'low')
  await userEvent.click(screen.getByRole('button', { name: 'Approve with changes' }))
  expect(submitted).toEqual([{ priority: 'low' }])
})

test('the edit form lists fields as the card does, a day as a date, a time and notes as lines', async () => {
  const submitted: Record<string, unknown>[] = []
  render(
    <EditForm
      proposal={{
        ...proposal({}),
        args: { title: 'Read ch. 1', due_date: '2026-12-12', due_time: '18:00', notes: 'p. 1–20' },
        input_schema: {
          // The schema's own order differs from the call's; the form follows the call.
          properties: {
            notes: { type: 'string', maxLength: 20000 },
            due_time: { anyOf: [{ type: 'string', format: 'time' }, { type: 'null' }] },
            due_date: { anyOf: [{ type: 'string', format: 'date' }, { type: 'null' }] },
            title: { type: 'string', maxLength: 300 },
          },
        },
      }}
      onSubmit={(args) => submitted.push(args)}
      onCancel={() => {}}
      disabled={false}
    />,
  )
  const labels = [...document.querySelectorAll('[data-slot=field-label]')].map((l) => l.textContent)
  expect(labels).toEqual(['Title', 'Due date', 'Due time', 'Notes'])
  expect(screen.getByLabelText('Due date')).toHaveTextContent('Dec 12, 2026')
  const time = screen.getByLabelText('Due time')
  expect(time).toHaveAttribute('type', 'time')
  expect(screen.getByLabelText('Notes').tagName).toBe('TEXTAREA')
  await userEvent.clear(time)
  await userEvent.type(time, '09:30')
  await userEvent.click(screen.getByRole('button', { name: 'Approve with changes' }))
  expect(submitted).toEqual([
    { title: 'Read ch. 1', due_date: '2026-12-12', due_time: '09:30', notes: 'p. 1–20' },
  ])
})
