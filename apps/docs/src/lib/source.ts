import { llms, loader } from 'fumadocs-core/source'
import { icons, type LucideIcon } from 'lucide-react'
import { createElement } from 'react'
import { defineDocs } from 'fumadocs-mdx/macro'
import { metaSchema, pageSchema } from 'fumadocs-core/source/schema'
import { openapiPlugin } from 'fumadocs-openapi/server'
import { i18n } from './i18n'
import { docsRoute } from './shared'

// `icons` is a namespace re-export; read it through a plain record so lookups by name are allowed.
const lucideIcons: Record<string, LucideIcon> = icons

const docs = defineDocs({
  dir: 'content/docs',
  docs: {
    schema: pageSchema,
    postprocess: {
      includeProcessedMarkdown: true,
    },
  },
  meta: {
    schema: metaSchema,
  },
})

// See https://fumadocs.dev/docs/headless/source-api for more info
export const source = loader({
  baseUrl: docsRoute,
  source: docs.toFumadocsSource(),
  i18n,
  plugins: [openapiPlugin()],
  // `icon` in meta.json / frontmatter names a lucide icon.
  icon(icon) {
    const component = icon ? lucideIcons[icon] : undefined
    if (component) return createElement(component)
  },
})

export const docsLlms = llms(source, {
  renderPage: async (page) => `# ${page.data.title} (${page.url})

${await page.data.getText('processed')}`,
})
