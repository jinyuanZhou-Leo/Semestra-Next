/**
 * After a deploy the old chunk names are gone: a failed `import()` of one reloads the page once
 * to get the new ones. Returns whether it reloads (the caller then keeps waiting rather than
 * showing an error). `preloadable` gets the same from TanStack Router's `lazyRouteComponent`;
 * this is for the other `import()`s (the registry, Sem's Mermaid).
 */
export function reloadOnceIfMissing(error: unknown): boolean {
  const message = error instanceof Error ? error.message : ''
  const missing =
    /^(Failed to fetch|error loading) dynamically imported module|^Importing a module script failed/
  if (!missing.test(message) || typeof sessionStorage === 'undefined') return false
  const key = `semestra:reloaded-for:${message}`
  if (sessionStorage.getItem(key)) return false
  sessionStorage.setItem(key, '1')
  window.location.reload()
  return true
}
