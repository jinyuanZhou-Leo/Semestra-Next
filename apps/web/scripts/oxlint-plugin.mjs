// Semestra's own oxlint rules (loaded by `jsPlugins` in the repository's .oxlintrc.json).
//
// `refresh-without-waiting` (M00 §4.7): a write is done once the server answered it. Refetching
// what it changed is started, never waited for: TanStack Query waits for a promise returned from a
// mutation's `onSuccess`/`onSettled` before `mutate`'s callbacks run and `isPending` turns false,
// so a returned or awaited refetch kept dialogs open and switches still for a second round trip,
// and for ever while offline (the refetch pauses). So the promise of a refetch must not flow out:
// not awaited, not returned, not the body of an arrow function. Invalidate helpers
// (`invalidateOperations`, each module's `invalidateX`) return void. A caller that truly needs the
// fresh data first (before navigating to what it created) waits with `refreshed()` from
// `@/app/api`, which is bounded (`atMost`).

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
      callee.property.name === 'resetQueries'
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

const MESSAGE =
  'Start the refetch, do not wait for it (M00 §4.7): drop the await/return (write `void` before a query client call). To wait for fresh data before going on, use refreshed() from @/app/api.'

const refreshWithoutWaiting = {
  create(context) {
    if (/\.test\.tsx?$/.test(context.filename)) return {}
    const report = (node) => context.report({ node, message: MESSAGE })
    return {
      AwaitExpression(node) {
        for (const call of refreshesIn(node.argument)) report(call)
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
