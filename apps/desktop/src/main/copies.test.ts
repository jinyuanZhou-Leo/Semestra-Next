import { existsSync, readdirSync, readFileSync, statSync, utimesSync } from 'node:fs'
import { basename, join } from 'node:path'
import { expect, test } from 'vitest'
import { Copies, safeName } from './copies.ts'
import { newFolder } from './fixtures.ts'
import { ORIGIN } from './forward.ts'

/** The server: each address answers with a file of that name. */
const serve = async (url: string) => {
  const name = decodeURIComponent(url.slice(`${ORIGIN}/`.length))
  if (name === 'gone') return new Response(null, { status: 404 })
  return new Response(`<${name}>`, {
    headers: {
      'content-disposition': `attachment; filename="x"; filename*=UTF-8''${encodeURIComponent(name.replace(/^\d /, ''))}`,
    },
  })
}
const url = (name: string) => `/${encodeURIComponent(name)}`

test('files and a folder with folders are dragged as they are in Semestra', async () => {
  const folder = join(newFolder(), 'copies')
  const copies = new Copies(folder, serve)
  const { id, missing } = await copies.prepare([
    { url: url('讲义 1%.pdf') },
    { url: url('1 Notes.pdf') },
    { url: url('2 notes.pdf') },
    { url: url('week.pdf'), folders: ['Week 1: Intro', 'Slides'] },
  ])
  expect(missing).toEqual([])
  const dragged = copies.toDrag(id)
  expect(dragged.map((path) => basename(path)).toSorted()).toEqual(
    // The names of the two alike depend on which came first.
    expect.arrayContaining(['讲义 1%.pdf', 'Week 1_ Intro']),
  )
  expect(dragged).toHaveLength(4)
  expect(new Set(dragged.map((path) => path.toLowerCase())).size).toBe(4)
  const inside = dragged.find((path) => path.endsWith('Intro'))!
  expect(readFileSync(join(inside, 'Slides/week.pdf'), 'utf8')).toBe('<week.pdf>')
  expect(copies.wereDragged(dragged)).toBe(true)

  // Another copy, opened in an app and dragged from there, is not what was dragged out.
  const opened = await copies.toOpen(url('A.pdf'))
  expect(copies.wereDragged([opened!])).toBe(false)
  expect(copies.wereDragged([])).toBe(false)
})

test('a file that cannot be had is told, and the others go without it', async () => {
  const copies = new Copies(join(newFolder(), 'copies'), serve)
  const { id, missing } = await copies.prepare([
    { url: '/gone', folders: ['Week 1'] },
    { url: url('a.pdf'), folders: ['Week 1'] },
  ])
  expect(missing).toEqual([0])
  const [week] = copies.toDrag(id)
  expect(readdirSync(week!)).toEqual(['a.pdf'])
})

test('without any of the files nothing is left behind, and only Semestra is asked', async () => {
  const folder = join(newFolder(), 'copies')
  const copies = new Copies(folder, serve)
  await expect(copies.prepare([{ url: '/gone' }])).rejects.toThrow('none')
  await expect(copies.prepare([{ url: 'https://example.com/a.pdf' }])).rejects.toThrow('none')
  expect(readdirSync(folder)).toEqual([])
  expect(copies.toDrag('..')).toEqual([])
})

test('what is opened elsewhere cannot be changed, and what would run is not opened', async () => {
  const folder = join(newFolder(), 'copies')
  const copies = new Copies(folder, serve)
  const path = await copies.toOpen(url('Lab 1.DOCX'))
  expect(basename(path!)).toBe('Lab 1.DOCX')
  expect(statSync(path!).mode & 0o222).toBe(0)
  for (const name of ['setup.exe', 'run.command', 'page.html', 'a.pdf.py', 'noextension'])
    expect(await copies.toOpen(url(name))).toBeNull()
})

test('copies go after a day', async () => {
  const folder = join(newFolder(), 'copies')
  const copies = new Copies(folder, serve)
  const old = await copies.toOpen(url('old.pdf'))
  const { id: before } = await copies.prepare([{ url: url('new.pdf') }])
  const longAgo = Date.now() / 1000 - 2 * 24 * 60 * 60
  utimesSync(join(old!, '..'), longAgo, longAgo)
  expect(new Copies(folder, serve).toDrag(before)).toEqual([])
  expect(existsSync(old!)).toBe(false)
  expect(copies.toDrag(before)).toHaveLength(1)
})

test('a name fits every system', () => {
  expect(safeName('a/b\\c:d?.pdf')).toBe('a_b_c_d_.pdf')
  expect(safeName('..')).toBe('_')
  expect(safeName('../x')).toBe('_._x')
  expect(safeName('CON.txt')).toBe('_CON.txt')
  expect(safeName('Lecture. ')).toBe('Lecture')
  expect(safeName('invoice\u202efdp.exe')).toBe('invoicefdp.exe')
  const long = safeName(`${'课'.repeat(200)}.pdf`)
  expect(long).toMatch(/^课+\.pdf$/)
  expect(Buffer.byteLength(long)).toBeLessThanOrEqual(180)
})
