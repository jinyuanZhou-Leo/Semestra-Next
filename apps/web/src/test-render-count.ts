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
  child: Fiber | null
  sibling: Fiber | null
  alternate: Fiber | null
}

/** React's `PerformedWork` fiber flag: the component's function ran in this commit. */
const PERFORMED_WORK = 1

let counts: Map<string, number> | null = null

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
    if (!counts) return
    for (let child = root.current.child; child; child = child.sibling) visit(child, child.alternate)
  },
  onCommitFiberUnmount() {},
  onPostCommitFiberRoot() {},
  checkDCE() {},
}

;(globalThis as { __REACT_DEVTOOLS_GLOBAL_HOOK__?: unknown }).__REACT_DEVTOOLS_GLOBAL_HOOK__ ??=
  hook

/**
 * Runs `action` (wrap it as usual: `user.click`, or `act` for a store write) and returns how many
 * times each named component rendered while it ran. Wait for what the action leads to inside it.
 */
export async function countRenders(action: () => unknown): Promise<Map<string, number>> {
  const mine = new Map<string, number>()
  counts = mine
  try {
    await action()
  } finally {
    counts = null
  }
  return mine
}

/**
 * Waits until the page has gone quiet: a short while passes without React rendering anything
 * (queries answered, lazy code loaded). Count an action's renders after it, so they are the
 * action's own.
 */
export async function whenIdle(): Promise<void> {
  const quiet = 50
  const deadline = Date.now() + 5000
  for (;;) {
    const renders = await countRenders(() => new Promise((resolve) => setTimeout(resolve, quiet)))
    if (renders.size === 0) return
    if (Date.now() > deadline) {
      throw new Error(`Still rendering: ${[...renders.keys()].slice(0, 10).join(', ')}`)
    }
  }
}
