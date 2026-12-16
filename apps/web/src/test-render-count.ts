import { QueryClient } from '@tanstack/react-query'

// Counts which components render, for tests that check an action renders only what it changed
// (checking one row of a list renders that row, not the list). Imported first by `test-setup.ts`:
// React DOM looks for the DevTools hook when it loads, so the hook has to be there before.
//
// `<Profiler>` would be the public API, but it reports a subtree's commits, not which components
// rendered, and the lists would have to wrap their rows in it. So this does what React DevTools
// does: React calls the hook after each commit, and a component rendered in that commit is a new
// fiber (mounted) or one marked `PerformedWork`. Subtrees React skipped keep their old fibers and
// are not walked. These are React internals: when upgrading React, check that
// `row-selection.test.tsx` still counts (it fails if nothing is counted).

type Fiber = {
  type: unknown
  flags: number
  memoizedProps: unknown
  child: Fiber | null
  sibling: Fiber | null
  alternate: Fiber | null
}

/** React's `PerformedWork` fiber flag: the component's function ran in this commit. */
const PERFORMED_WORK = 1

let counts: Map<string, number> | null = null
/** Every React root committed so far: what `Renders.get` and `whenIdle` look through. */
const roots = new Set<{ current: Fiber }>()

function nameOf(type: unknown): string | null {
  if (typeof type === 'function') {
    const fn = type as { displayName?: string; name?: string }
    return fn.displayName || fn.name || null
  }
  if (type && typeof type === 'object') {
    // memo() and forwardRef() wrap the function.
    const inner =
      (type as { type?: unknown; render?: unknown }).type ?? (type as { render?: unknown }).render
    return inner ? nameOf(inner) : null
  }
  return null
}

function visit(fiber: Fiber, previous: Fiber | null) {
  const name = nameOf(fiber.type)
  if (name && counts && (!previous || (fiber.flags & PERFORMED_WORK) !== 0)) {
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  // Children React did not work on are the same fibers as before: nothing below rendered.
  if (previous && fiber.child === previous.child) return
  for (let child = fiber.child; child; child = child.sibling) visit(child, child.alternate)
}

const hook = {
  supportsFiber: true,
  renderers: new Map<number, unknown>(),
  inject(renderer: unknown) {
    hook.renderers.set(1, renderer)
    return 1
  },
  onCommitFiberRoot(_id: number, root: { current: Fiber }) {
    roots.add(root)
    if (!counts) return
    for (let child = root.current.child; child; child = child.sibling) visit(child, child.alternate)
  },
  onCommitFiberUnmount() {},
  onPostCommitFiberRoot() {},
  checkDCE() {},
}

;(globalThis as { __REACT_DEVTOOLS_GLOBAL_HOOK__?: unknown }).__REACT_DEVTOOLS_GLOBAL_HOOK__ ??=
  hook

/** Every fiber mounted now, in every root (an unmounted root has none left). */
function* mounted(): Generator<Fiber> {
  const stack: Fiber[] = []
  for (const root of roots) if (root.current.child) stack.push(root.current.child)
  for (let fiber = stack.pop(); fiber; fiber = stack.pop()) {
    yield fiber
    if (fiber.sibling) stack.push(fiber.sibling)
    if (fiber.child) stack.push(fiber.child)
  }
}

/** How many times each component rendered while an action ran. */
export class Renders {
  constructor(private readonly counts: ReadonlyMap<string, number>) {}

  /**
   * How many times components named `name` rendered: 0 when they are on the page but did not.
   * Throws for a name neither rendered nor on the page (renamed, split, never shown), so that
   * "did not render" cannot pass because the component is not there to render.
   */
  get(name: string): number {
    const count = this.counts.get(name)
    if (count !== undefined) return count
    for (const fiber of mounted()) if (nameOf(fiber.type) === name) return 0
    throw new Error(`No component named ${name} is on the page`)
  }
}

/**
 * Runs `action` (wrap it as usual: `user.click`, or `act` for a store write) and returns how many
 * times each named component rendered while it ran. Wait for what the action leads to inside it.
 */
export async function countRenders(action: () => unknown): Promise<Renders> {
  return new Renders(await record(action))
}

async function record(action: () => unknown): Promise<Map<string, number>> {
  const mine = new Map<string, number>()
  counts = mine
  try {
    await action()
  } finally {
    counts = null
  }
  return mine
}

/** The query clients of the page (the `client` of each `QueryClientProvider`). */
function queryClients(): QueryClient[] {
  const found = new Set<QueryClient>()
  for (const fiber of mounted()) {
    const client = (fiber.memoizedProps as { client?: unknown } | null)?.client
    if (client instanceof QueryClient) found.add(client)
  }
  return [...found]
}

/**
 * Waits until the page has gone quiet: no query or mutation in flight, and a while passes
 * without React rendering anything (lazy code loaded, answers rendered). Count an action's
 * renders after it, so they are the action's own.
 *
 * It waits with real timers: under `vi.useFakeTimers()` it never returns (advance the timers
 * yourself there, or switch back to real ones first).
 */
export async function whenIdle(): Promise<void> {
  const quiet = 50
  const deadline = Date.now() + 5000
  for (;;) {
    const busy = queryClients().some((c) => c.isFetching() > 0 || c.isMutating() > 0)
    const renders = await record(() => new Promise((resolve) => setTimeout(resolve, quiet)))
    if (!busy && renders.size === 0) return
    if (Date.now() > deadline) {
      const what = busy ? ['queries in flight'] : [...renders.keys()].slice(0, 10)
      throw new Error(`Still busy: ${what.join(', ')}`)
    }
  }
}
