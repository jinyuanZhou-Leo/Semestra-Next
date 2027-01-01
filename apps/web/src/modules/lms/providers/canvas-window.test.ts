import { expect, test } from 'vitest'
import { canvasAddress, canvasBase } from './canvas-window'

const address = (typed: string) => {
  const base = canvasBase(typed)
  return base && canvasAddress(base)
}

test("an address copied from one of Canvas's pages means the site it is on", () => {
  for (const page of [
    'courses/123/assignments',
    'login/canvas',
    'profile/settings',
    'accounts/1',
    'calendar#view_name=month',
    'calendar2',
    'dashboard',
    'conversations',
    'groups/7',
    'files/folder',
    'grades',
    'search/all_courses',
    'users/42',
    'about/42',
  ]) {
    expect([page, address(`q.utoronto.ca/${page}`)]).toEqual([page, 'https://q.utoronto.ca'])
    expect([page, address(`https://school.edu/canvas/${page}`)]).toEqual([
      page,
      'https://school.edu/canvas',
    ])
  }
  // Only a whole part of the path names a page.
  expect(address('school.edu/canvas-files')).toBe('https://school.edu/canvas-files')
})
