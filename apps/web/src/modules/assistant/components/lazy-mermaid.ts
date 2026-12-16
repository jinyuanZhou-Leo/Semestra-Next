import type { DiagramPlugin } from '@streamdown/mermaid'
import { reloadOnceIfMissing } from '@/app/reload-once'

let loading: Promise<DiagramPlugin> | undefined

/**
 * The official plugin, loaded once. A failed load is tried again by the next diagram, and a chunk
 * missing after a deploy reloads the page once, as `preloadable` does for components.
 */
function official(): Promise<DiagramPlugin> {
  loading ??= import('@streamdown/mermaid').then(
    (plugin) => plugin.mermaid,
    (error: unknown) => {
      loading = undefined
      if (reloadOnceIfMissing(error)) return new Promise<never>(() => {})
      throw error
    },
  )
  return loading
}

/**
 * Streamdown's Mermaid plugin, loaded by the first diagram an answer draws: the official plugin
 * (`@streamdown/mermaid`) imports Mermaid itself (about 200 kB gzip) at the top, so using it as
 * is puts Mermaid in every answer's code. This one has the same `DiagramPlugin` interface and
 * hands each call to the official plugin once it has loaded (`render` is async already).
 */
export const mermaid: DiagramPlugin = {
  name: 'mermaid',
  type: 'diagram',
  language: 'mermaid',
  getMermaid: (config) => {
    let current = config
    return {
      initialize: (next) => {
        current = next
      },
      render: async (id, source) => (await official()).getMermaid(current).render(id, source),
    }
  },
}
