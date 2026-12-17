import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === 'generated' ? [] : sources(path)
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : []
  })
}

test('every table with sorting gives its columns the shared sort rule by default', () => {
  const missing = sources('src')
    .map((path) => ({ path, text: readFileSync(path, 'utf8') }))
    .filter(({ text }) => text.includes('useTable({') && text.includes('onSortingChange'))
    .filter(({ text }) => !text.includes('defaultColumn: sortableByValue'))
    .map(({ path }) => path)
  expect(missing).toEqual([])
})
