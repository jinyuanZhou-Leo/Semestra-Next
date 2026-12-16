import type { DiagramPlugin } from '@streamdown/mermaid'

const official = () => import('@streamdown/mermaid').then((plugin) => plugin.mermaid)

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
