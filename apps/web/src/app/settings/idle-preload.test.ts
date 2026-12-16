import { expect, test, vi } from 'vitest'
import { preload } from '../extensions'
import { builtInModules } from '../registry'
import { buildNavigation } from './groups'

// Watches whether the charts library gets imported; the module itself is the real one.
const imported = vi.hoisted(() => ({ recharts: false }))
vi.mock('recharts', async (importOriginal) => {
  imported.recharts = true
  return importOriginal()
})

const sections = builtInModules.flatMap((module) => module.settingsSections ?? [])
const load = (level: 'account' | 'program' | 'term' | 'course', group?: string) => {
  const groups = buildNavigation(sections, level)
  const shown = group ? groups.find((g) => g.id === group) : groups[0]
  return Promise.all((shown?.sections ?? []).map((section) => preload(section.component)))
}

test('the groups settings preload while idle leave the charts to the groups that show one', async () => {
  // What `SettingsDialog` preloads once the page has settled: each level's first group.
  await Promise.all([load('account'), load('program'), load('term'), load('course')])
  expect(imported.recharts).toBe(false)
  // The storage chart of the "Data" group.
  await load('account', 'data')
  expect(imported.recharts).toBe(true)
})
