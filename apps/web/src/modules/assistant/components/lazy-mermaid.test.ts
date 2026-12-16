import { expect, test, vi } from 'vitest'
import { mermaid } from './lazy-mermaid'

const render = vi.fn<(id: string, source: string) => Promise<{ svg: string }>>(
  async (id, source) => ({ svg: `<svg id="${id}">${source}</svg>` }),
)
const getMermaid = vi.fn<(config?: unknown) => unknown>(() => ({
  initialize: vi.fn<() => void>(),
  render,
}))
const loaded = vi.fn<() => void>()

vi.mock('@streamdown/mermaid', () => {
  loaded()
  return { mermaid: { getMermaid } }
})

test('Mermaid loads with the first diagram, and the official plugin draws it with the config', async () => {
  const instance = mermaid.getMermaid({ theme: 'dark' })
  // Asking for the instance (every answer with a diagram block does) loads nothing yet.
  expect(loaded).not.toHaveBeenCalled()
  expect(await instance.render('d1', 'graph TD; A-->B')).toEqual({
    svg: '<svg id="d1">graph TD; A-->B</svg>',
  })
  expect(loaded).toHaveBeenCalledTimes(1)
  expect(getMermaid).toHaveBeenLastCalledWith({ theme: 'dark' })
  // A config set on the instance later is the one the next diagram is drawn with.
  instance.initialize({ theme: 'neutral' })
  await instance.render('d2', 'graph LR; A-->B')
  expect(getMermaid).toHaveBeenLastCalledWith({ theme: 'neutral' })
})

test('a failed load is tried again by the next diagram', async () => {
  vi.resetModules()
  let attempts = 0
  vi.doMock('@streamdown/mermaid', () => {
    attempts += 1
    if (attempts === 1) throw new Error('network')
    return { mermaid: { getMermaid } }
  })
  const { mermaid: fresh } = await import('./lazy-mermaid')
  const instance = fresh.getMermaid()
  await expect(instance.render('d1', 'graph TD; A-->B')).rejects.toThrow('error when mocking')
  expect(await instance.render('d2', 'graph TD; A-->B')).toEqual({
    svg: '<svg id="d2">graph TD; A-->B</svg>',
  })
  expect(attempts).toBe(2)
})
