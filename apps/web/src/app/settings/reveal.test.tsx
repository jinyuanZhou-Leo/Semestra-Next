import { afterEach, expect, test, vi } from 'vitest'
import { revealTarget } from './search'

// Where opening a result scrolls the settings pane (M11 §5.2), with the layout jsdom lacks given.

afterEach(() => {
  document.body.replaceChildren()
})

/** A pane `height` tall holding a section whose row ends `rowBottom` below the section's top. */
function pane(height: number, rowBottom: number) {
  const viewport = document.createElement('div')
  viewport.dataset.slot = 'scroll-area-viewport'
  Object.defineProperty(viewport, 'clientHeight', { value: height })
  const section = document.createElement('section')
  section.dataset.settingsSection = 'grades'
  section.style.scrollMarginTop = '24px'
  section.getBoundingClientRect = () => DOMRect.fromRect({ y: 500, height: rowBottom + 40 })
  const row = document.createElement('div')
  row.id = 'grades.round'
  row.getBoundingClientRect = () => DOMRect.fromRect({ y: 500 + rowBottom - 40, height: 40 })
  section.append(row)
  viewport.append(section)
  document.body.append(viewport)
  section.scrollIntoView = vi.fn<(options?: ScrollIntoViewOptions | boolean) => void>()
  row.scrollIntoView = vi.fn<(options?: ScrollIntoViewOptions | boolean) => void>()
  return { viewport, section, row }
}

test('a row that fits under its section heading brings the heading to the top', () => {
  const { viewport, section, row } = pane(600, 400)
  revealTarget(viewport, 'grades.round')()
  expect(section.scrollIntoView).toHaveBeenCalledWith({ block: 'start' })
  expect(row.scrollIntoView).not.toHaveBeenCalled()
})

test('a row too far down its section for both goes to the middle', () => {
  const { viewport, section, row } = pane(600, 580)
  revealTarget(viewport, 'grades.round')()
  expect(row.scrollIntoView).toHaveBeenCalledWith({ block: 'center' })
  expect(section.scrollIntoView).not.toHaveBeenCalled()
})

test('a block is placed by its heading, not by the long list under it', () => {
  const { viewport, section, row } = pane(600, 2000)
  row.setAttribute('data-settings-block', '')
  const heading = document.createElement('div')
  heading.getBoundingClientRect = () => DOMRect.fromRect({ y: 560, height: 40 })
  row.prepend(heading)
  revealTarget(viewport, 'grades.round')()
  expect(section.scrollIntoView).toHaveBeenCalledWith({ block: 'start' })
})

test('a row that is not there highlights its section, and nothing moves when the row comes later', async () => {
  const { viewport, section, row } = pane(600, 400)
  row.remove()
  section.id = 'grades'
  const header = document.createElement('header')
  section.prepend(header)
  const button = document.createElement('button')
  document.body.append(button)
  button.focus()

  const cleanup = revealTarget(viewport, 'grades.round')
  expect(section.scrollIntoView).toHaveBeenCalledWith({ block: 'start' })
  expect(header).toHaveAttribute('data-search-target')

  // The row shows up afterwards (its data came in, a provider was added): it is not scrolled
  // to, highlighted or focused.
  const control = document.createElement('input')
  row.append(control)
  section.append(row)
  await new Promise((resolve) => setTimeout(resolve, 0))
  await new Promise((resolve) => requestAnimationFrame(resolve))
  expect(row.scrollIntoView).not.toHaveBeenCalled()
  expect(row).not.toHaveAttribute('data-search-target')
  expect(document.activeElement).toBe(button)
  expect(section.scrollIntoView).toHaveBeenCalledTimes(1)
  cleanup()
  expect(header).not.toHaveAttribute('data-search-target')
})
