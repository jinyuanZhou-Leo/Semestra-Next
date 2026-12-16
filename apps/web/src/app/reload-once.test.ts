import { afterEach, expect, test, vi } from 'vitest'
import { reloadOnceIfMissing } from './reload-once'

afterEach(() => {
  vi.unstubAllGlobals()
})

function browser() {
  const reload = vi.fn<() => void>()
  const stored = new Map<string, string>()
  vi.stubGlobal('window', { location: { reload } })
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
  })
  return reload
}

test('a chunk missing after a deploy reloads the page once, then fails as usual', () => {
  const reload = browser()
  const missing = new Error('Failed to fetch dynamically imported module: /assets/mermaid-1a2b.js')
  expect(reloadOnceIfMissing(missing)).toBe(true)
  expect(reload).toHaveBeenCalledTimes(1)
  // The reloaded page still misses it: no loop.
  expect(reloadOnceIfMissing(missing)).toBe(false)
  expect(reload).toHaveBeenCalledTimes(1)
})

test('other failures do not reload', () => {
  const reload = browser()
  expect(reloadOnceIfMissing(new Error('network'))).toBe(false)
  expect(reload).not.toHaveBeenCalled()
})
