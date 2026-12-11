import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'

/**
 * `theme.css` restyles the generated shadcn components by their `data-slot`. A regenerated
 * component that renames or drops a slot would leave its rule matching nothing, silently.
 */
const SRC = join(import.meta.dirname, '..')

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)],
  )
}

test('every data-slot that theme.css targets is still set by a component in src/ui', () => {
  const css = readFileSync(join(SRC, 'app/theme.css'), 'utf8')
  const targeted = [
    ...new Set([...css.matchAll(/data-slot=['"]([a-z0-9-]+)['"]/g)].map((match) => match[1]!)),
  ]
  const ui = files(join(SRC, 'ui'))
    .filter((f) => /\.tsx$/.test(f))
    .map((f) => readFileSync(f, 'utf8'))
    .join('\n')
  expect(targeted.length).toBeGreaterThan(10)
  const missing = targeted.filter((slot) => !ui.includes(`data-slot="${slot}"`))
  expect(missing).toEqual([])
})
