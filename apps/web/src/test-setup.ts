// First: React DOM looks for this hook when it loads.
import './test-render-count'
import '@testing-library/jest-dom/vitest'
import { configure } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, vi } from 'vitest'
import { loadSignedInErrors } from './lib/errors'
import { FakeEventSource } from './test-event-source'
import { server } from './test-utils'

// Every test file talks to the same msw server, started here and not by each file: a request
// without a handler fails its test (`test-utils`) in every file, and no test reaches the real
// network. A file that once forgot to start it sent a card's save to localhost, answered after
// the file's DOM was gone ("window is not defined", 2.19.0).
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
afterEach(() => server.resetHandlers())
afterAll(() => server.close())

// How long `findBy…` and `waitFor` wait. The default second is too short when a CI runner's
// cores are shared by several test files, each loading lazy pages and dialogs for the first
// time; a test that passes is not slower for it. Tests don't set their own.
configure({ asyncUtilTimeout: 5000 })

// The signed-in pages' error messages, which the app loads with the module registry: tests render
// those pages' components without it. `lib/errors.test.ts` (no setup) checks the sign-in page.
await loadSignedInErrors()

// jsdom gaps used by input-otp and Base UI.
Element.prototype.getAnimations ??= () => []
document.elementFromPoint ??= () => null
// cmdk scrolls the selected command into view.
Element.prototype.scrollIntoView ??= () => {}
window.matchMedia ??= (query: string) =>
  ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  }) as MediaQueryList
// ProseMirror (the assistant's input) measures the selection to scroll it into view.
Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList
Range.prototype.getBoundingClientRect ??= () => new DOMRect()
// jsdom prints "not implemented" for scrolling, which the router does on every navigation.
window.scrollTo = () => {}
// Calligraph splits text into per-character nodes; tests read the text AnimatedNumber also renders.
vi.mock('calligraph', () => ({ Calligraph: () => null }))
globalThis.EventSource ??= FakeEventSource as unknown as typeof EventSource
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
}
// Embla (shadcn's Carousel) watches which slides are in view.
globalThis.IntersectionObserver ??= class {
  readonly root = null
  readonly rootMargin = ''
  readonly thresholds = []
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return []
  }
} as unknown as typeof IntersectionObserver

// Vitest runs with `globals: false`, so Testing Library cannot register its own cleanup.
import { cleanup } from '@testing-library/react'
afterEach(() => cleanup())
