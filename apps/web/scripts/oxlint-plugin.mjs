// Semestra's own oxlint rules (loaded by `jsPlugins` in the repository's .oxlintrc.json).
//
// `refresh-without-waiting` (M00 §4.7): a write is done once the server answered it. Refetching
// what it changed is started, never waited for: TanStack Query waits for a promise returned from a
// mutation's `onSuccess`/`onSettled` before `mutate`'s callbacks run and `isPending` turns false,
// so a returned or awaited refetch kept dialogs open and switches still for a second round trip,
// and for ever while offline (the refetch pauses). So the promise of a refetch must not flow out:
// not awaited, not returned, not the body of an arrow function. Invalidate helpers
// (`invalidateOperations`, each module's `invalidateX`) return void. A caller that truly needs the
// fresh data first waits with `refreshed()` from `@/app/refreshed`, which is bounded (`atMost`).
//
// What it reports, exactly:
// - `await`, `return` or an arrow function's body that is a refetch call or holds one (in
//   `Promise.all([...])`, `a ?? b`, …, not inside a nested function or after `void`): a call named
//   `invalidate…` (any receiver), or a `.refetchQueries()`, `.resetQueries()` or `.refetch()`
//   method call (the last one a `useQuery` result's). An arrow body is reported only for method
//   calls (the app's `invalidate…` helpers return void, so `() => invalidateX(q)` is fine);
// - `await` of a call to a function declared in the same file (`const refresh = () => …`,
//   `function done() {…}`) that only starts a refetch: its body calls one (directly or through
//   another such function), awaits nothing, never calls `refreshed`, and gives back nothing but
//   a refetch call. Awaiting it waits for nothing, or for the refetch. A function that also
//   awaits other work (a save) is left alone.
// Not covered: wrappers imported from another file, a refetch's promise kept in a variable first,
// and `fetchQuery`/`ensureQueryData` (reads a caller needs before it can decide, e.g. which AI
// purposes still lack a model).

/** Calls that start a refetch. */
function isRefresh(node) {
  if (node.type !== 'CallExpression') return false
  const callee = node.callee
  if (callee.type === 'Identifier') return /^invalidate([A-Z]|$)/.test(callee.name)
  if (
    callee.type === 'MemberExpression' &&
    !callee.computed &&
    callee.property.type === 'Identifier'
  )
    return (
      /^invalidate([A-Z]|$)/.test(callee.property.name) ||
      callee.property.name === 'refetchQueries' ||
      callee.property.name === 'resetQueries' ||
      callee.property.name === 'refetch'
    )
  return false
}

/** Only the query client's own methods return a promise; the app's helpers return void. */
function returnsPromise(node) {
  return node.callee.type === 'MemberExpression'
}

const FUNCTION = new Set(['ArrowFunctionExpression', 'FunctionExpression', 'FunctionDeclaration'])

/**
 * The refresh calls whose promise is the value of `node` or part of it (`Promise.all([...])`,
 * `a ?? b`), not looking into functions or past `void`.
 */
function refreshesIn(node, found = []) {
  if (!node || typeof node.type !== 'string' || FUNCTION.has(node.type)) return found
  if (node.type === 'UnaryExpression' && node.operator === 'void') return found
  if (isRefresh(node)) found.push(node)
  for (const key of Object.keys(node)) {
    if (key === 'parent') continue
    const value = node[key]
    if (Array.isArray(value)) for (const child of value) refreshesIn(child, found)
    else if (value && typeof value === 'object' && typeof value.type === 'string')
      refreshesIn(value, found)
  }
  return found
}

/** Every node under `node`, not looking into nested functions. */
function* walk(node) {
  if (!node || typeof node.type !== 'string') return
  yield node
  for (const key of Object.keys(node)) {
    if (key === 'parent') continue
    const value = node[key]
    const children = Array.isArray(value) ? value : [value]
    for (const child of children)
      if (
        child &&
        typeof child === 'object' &&
        typeof child.type === 'string' &&
        !FUNCTION.has(child.type)
      )
        yield* walk(child)
  }
}

/** The name a plain call calls (`refresh()`), if any. */
const calledName = (node) =>
  node.type === 'CallExpression' && node.callee.type === 'Identifier' ? node.callee.name : null

/**
 * The functions declared in the file (by name) whose body starts a refetch, directly or through
 * another of them, and never waits with `refreshed`.
 */
function refreshWrappers(program) {
  /** Each named function's body (a block, or an arrow function's expression). */
  const bodies = []
  const all = (node) => {
    if (!node || typeof node.type !== 'string') return
    if (node.type === 'FunctionDeclaration' && node.id) bodies.push([node.id.name, node.body])
    if (
      node.type === 'VariableDeclarator' &&
      node.id.type === 'Identifier' &&
      node.init &&
      FUNCTION.has(node.init.type)
    )
      bodies.push([node.id.name, node.init.body])
    for (const key of Object.keys(node)) {
      if (key === 'parent') continue
      const value = node[key]
      for (const child of Array.isArray(value) ? value : [value])
        if (child && typeof child === 'object' && typeof child.type === 'string') all(child)
    }
  }
  all(program)
  /** What the function gives back: an arrow function's expression, or each `return`'s value. */
  const results = (body) =>
    body.type === 'BlockStatement'
      ? [...walk(body)].filter((n) => n.type === 'ReturnStatement').map((n) => n.argument)
      : [body]
  const found = new Set()
  const starts = (call) => isRefresh(call) || found.has(calledName(call))
  for (let grew = true; grew;) {
    grew = false
    for (const [name, body] of bodies) {
      if (found.has(name)) continue
      const nodes = [...walk(body)]
      const calls = nodes.filter((n) => n.type === 'CallExpression')
      // A function that waits for anything, or gives back anything but a refetch, does more
      // than start one: awaiting it means something.
      const only =
        !nodes.some((n) => n.type === 'AwaitExpression') &&
        !calls.some((call) => calledName(call) === 'refreshed') &&
        results(body).every(
          (value) =>
            !value ||
            (value.type === 'UnaryExpression' && value.operator === 'void') ||
            (value.type === 'CallExpression' && starts(value)),
        )
      if (only && calls.some(starts)) {
        found.add(name)
        grew = true
      }
    }
  }
  return found
}

const MESSAGE =
  'Start the refetch, do not wait for it (M00 §4.7): drop the await/return (write `void` before a query client call). To wait for fresh data before going on, use refreshed() from @/app/refreshed.'

const WRAPPER_MESSAGE =
  'This function only starts a refetch (M00 §4.7): awaiting it waits for nothing, or for the refetch. Call it without await; to wait for fresh data, use refreshed() from @/app/refreshed.'

const refreshWithoutWaiting = {
  create(context) {
    if (/\.test\.tsx?$/.test(context.filename)) return {}
    const report = (node) => context.report({ node, message: MESSAGE })
    let wrappers = new Set()
    return {
      Program(node) {
        wrappers = refreshWrappers(node)
      },
      AwaitExpression(node) {
        for (const call of refreshesIn(node.argument)) report(call)
        const name = calledName(node.argument)
        if (name && wrappers.has(name))
          context.report({ node: node.argument, message: WRAPPER_MESSAGE })
      },
      ReturnStatement(node) {
        for (const call of refreshesIn(node.argument)) report(call)
      },
      ArrowFunctionExpression(node) {
        if (node.body.type === 'BlockStatement') return
        for (const call of refreshesIn(node.body)) if (returnsPromise(call)) report(call)
      },
    }
  },
}

export default {
  meta: { name: 'semestra' },
  rules: { 'refresh-without-waiting': refreshWithoutWaiting },
}
