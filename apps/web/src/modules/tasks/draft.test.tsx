import { renderHook, waitFor } from '@testing-library/react'
import { act } from 'react'
import { expect, test, vi } from 'vitest'
import { useNewTaskDraft } from './draft'

const loads = vi.hoisted(() => ({ count: 0 }))
// The first load of the date reader fails, as a chunk does on a network that drops.
vi.mock('./dates', async (original) => {
  loads.count += 1
  if (loads.count === 1) throw new Error('Failed to fetch dynamically imported module')
  return original()
})

const typing = () =>
  renderHook(() =>
    useNewTaskDraft({
      place: {
        initial: {
          due_date: null,
          due_time: null,
          priority: 'none',
          flagged: false,
          course_id: null,
          location: null,
          repeat: null,
        },
      },
      draftKey: 'test',
      unsaved: null,
      courses: [],
      timezone: 'America/Toronto',
      readCourse: false,
      enabled: true,
      onAdd: () => Promise.resolve(undefined),
    }),
  )

test('a date reader that failed to load is loaded again for the next new task', async () => {
  const first = typing()
  await waitFor(() => expect(loads.count).toBe(1))
  // Typing goes on without it.
  act(() => first.result.current.setTitle('Pay rent tomorrow'))
  expect(first.result.current.savedTitle).toBe('Pay rent tomorrow')
  first.unmount()

  const next = typing()
  act(() => next.result.current.setTitle('Pay rent tomorrow'))
  await waitFor(() => expect(next.result.current.values.due_date).not.toBeNull())
  expect(next.result.current.savedTitle).toBe('Pay rent')
})
