import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, expect, test, vi } from 'vitest'
import { newFolder } from './fixtures.ts'
import { filesIn, Opened } from './opened.ts'

afterEach(() => vi.useRealTimers())

test('the files among what the app is started with, however they are named', () => {
  const folder = newFolder()
  const pdf = join(folder, '大纲 1%.PDF')
  const ics = join(folder, 'timetable.ics')
  for (const path of [pdf, ics, join(folder, 'notes.txt')]) writeFileSync(path, '')
  mkdirSync(join(folder, 'folder.pdf'))
  const args = [
    '--no-sandbox',
    'timetable.ics',
    pathToFileURL(pdf).href,
    'notes.txt',
    'folder.pdf',
    'missing.pdf',
    'file://elsewhere/x.pdf',
  ]
  expect(filesIn(args, folder)).toEqual([ics, pdf])
})

test('files opened together arrive together, once, also one that is gone meanwhile', async () => {
  vi.useFakeTimers()
  const folder = newFolder()
  const paths = ['a.pdf', 'b.pdf'].map((name) => join(folder, name))
  for (const path of paths) writeFileSync(path, 'content')
  const heard = vi.fn<() => void>()
  const opened = new Opened(heard)
  opened.add([paths[0]!])
  vi.advanceTimersByTime(200)
  opened.add([paths[1]!])
  // Not in part.
  expect(await opened.take()).toEqual([])
  vi.advanceTimersByTime(300)
  expect(heard).toHaveBeenCalledOnce()
  rmSync(paths[1]!)
  const taken = await opened.take()
  expect(taken.map(({ name }) => name)).toEqual(['a.pdf', 'b.pdf'])
  expect(Buffer.from(taken[0]!.data!).toString()).toBe('content')
  expect(taken[1]!.data).toBeNull()
  expect(await opened.take()).toEqual([])
})
