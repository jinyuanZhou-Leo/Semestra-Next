import { loadSignedInErrors } from '@/lib/errors'
import { keepQueries } from './kept-queries'
import { reloadOnceIfMissing } from './reload-once'

type Registry = typeof import('./registry')

let loading: Promise<Registry> | undefined

/**
 * The module registry (every module's manifest, `registry.ts`), loaded once signed in: the
 * sign-in page never downloads it (M00 §4.4). Route loaders under `/_authed` wait for it, so the
 * signed-in layout and every page render with it loaded and import `./registry` as usual; code the
 * sign-in page loads must not import it, which the build checks (`loginBudget` in vite.config.ts).
 * The modules' error messages load with it (`loadSignedInErrors`), so the signed-in pages show
 * theirs and the sign-in page bundles only its own.
 * The first load also keeps the reads the manifests name (`keptQueries`), before any of them runs.
 * A failed load is tried again next time; a chunk missing after a deploy reloads the page once.
 */
export function loadRegistry(): Promise<Registry> {
  loading ??= Promise.all([import('./registry'), loadSignedInErrors()]).then(
    ([registry]) => {
      const kept = registry.keptQueries()
      keepQueries(
        kept.flatMap(({ operations }) => operations),
        {
          sameDay: kept.flatMap(({ sameDay = [] }) => sameDay),
          byDate: Object.assign({}, ...kept.map(({ byDate }) => byDate)),
          complete: true,
        },
      )
      return registry
    },
    (error: unknown) => {
      loading = undefined
      // While the page reloads, keep the route waiting rather than showing an error.
      if (reloadOnceIfMissing(error)) return new Promise<never>(() => {})
      throw error
    },
  )
  return loading
}
