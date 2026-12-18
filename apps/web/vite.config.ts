import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { createRequire } from 'node:module'
import path from 'node:path'
import { paraglideVitePlugin } from '@inlang/paraglide-js'
import tailwindcss from '@tailwindcss/vite'
import { tanstackRouter } from '@tanstack/router-plugin/vite'
import { sentryVitePlugin } from '@sentry/bundler-plugins/vite'
import react from '@vitejs/plugin-react'
import { type Plugin, type Rolldown, defineConfig, normalizePath } from 'vite'
import { viteStaticCopy } from 'vite-plugin-static-copy'

const { version } = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, 'package.json'), 'utf8'),
) as {
  version: string
}

// The PDF previewer (M07) needs pdf.js's character maps (CJK fonts) and standard fonts as files.
const pdfjsDir = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'))

// The Latin subsets of the two fonts load with the entry instead of when the first text renders,
// which also spares a relayout when they swap in. Other subsets (CJK uses system fonts) stay lazy.
const PRELOAD_FONTS = /^assets\/(inter|figtree)-latin-wght-normal-[\w-]+\.woff2$/

function preloadFonts(): Plugin {
  return {
    name: 'semestra:preload-fonts',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler: (_html, { bundle }) =>
        Object.keys(bundle ?? {})
          .filter((file) => PRELOAD_FONTS.test(file))
          .map((file) => ({
            tag: 'link',
            attrs: {
              rel: 'preload',
              as: 'font',
              type: 'font/woff2',
              href: `/${file}`,
              crossorigin: '',
            },
            injectTo: 'head' as const,
          })),
    },
  }
}

// Stable third-party chunks. Rolldown otherwise cuts shared code into many small chunks named after
// whatever happens to share them, and every release renames them. A group's chunk is downloaded
// whole by whichever page imports any of its modules, so each group holds only packages used by
// the same set of pages. Hashes of these chunks change only when the dependency does, so a release
// makes returning users download the app's own code, not React again (the icon groups are the
// exception: they hold the icons two or more chunks share, and that set follows the app).
// `loginBudget` below keeps the sign-in page from growing through any of this.
const nodeModules = (packages: string) => new RegExp(`node_modules[\\\\/](${packages})[\\\\/]`)
const vendorGroups = [
  // Needed by every page, the sign-in page too.
  { name: 'vendor-react', test: nodeModules('react|react-dom|scheduler|use-sync-external-store') },
  {
    name: 'vendor-core',
    test: nodeModules(
      '@tanstack[\\\\/](?:router-core|history|react-router|query-core|react-query|store|react-store)|sonner|semver|class-variance-authority|clsx',
    ),
  },
  // Base UI's positioning engine and shared utilities: every popup and the sign-in page use them.
  // Its components stay with the pages that use them: Combobox, Menu and Select are not for sign-in.
  {
    name: 'vendor-floating',
    test: nodeModules('@floating-ui[\\\\/][^\\\\/]+|@base-ui[\\\\/]utils'),
  },
  // Icons that two or more chunks share (one chunk per icon was the alternative); the rest stay
  // inside the chunk that uses them. The sign-in page's are a group of their own, so it does not
  // download the icons of every page behind it.
  {
    name: (id: string, ctx: Rolldown.ChunkingContext) =>
      onSignInPage(id, ctx) ? 'vendor-icons' : 'vendor-icons-app',
    debugName: 'vendor-icons',
    test: nodeModules('lucide-react'),
    minShareCount: 2,
  },
  // The desktop shell: sidebar pins and the assistant dock.
  {
    name: 'vendor-shell',
    test: nodeModules('@dnd-kit[\\\\/][^\\\\/]+|react-resizable-panels'),
  },
  // Keyboard shortcuts: the phone shell uses them too, so they stay out of the desktop-only shell group.
  { name: 'vendor-hotkeys', test: nodeModules('react-hotkeys-hook') },
  // The pinyin dictionary (command palette and Sem matching): its own chunk, so a release does not
  // rename it and returning users do not download it again.
  { name: 'vendor-pinyin', test: nodeModules('pinyin-pro') },
  // Pages with a table; the shell does not load it.
  { name: 'vendor-table', test: nodeModules('@tanstack[\\\\/](?:table-core|react-table)') },
  // The card boards (Today, term and course overview).
  { name: 'vendor-board', test: nodeModules('react-grid-layout|react-draggable|react-resizable') },
].map((group, index, all) => ({ ...group, priority: all.length - index }))

// The sign-in page: the entry and the login route, with everything they import statically.
const LOGIN_ROUTE = /src[\\/]routes[\\/]login\.tsx/

// `import { a, b as c } from '…'` and `export { default as a } from '…'`, in a module's code.
const IMPORT_LIST = /\bimport\s*\{([^}]*)\}\s*from\s*['"][^'"]+['"]/g
const REEXPORT_LIST = /\bexport\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g
/** The names a list brings in from the other module (`b as c` imports `b`) or offers (`a as b`). */
const listNames = (list = '', side: 'imported' | 'exported') =>
  list.split(',').flatMap((part) => {
    const pair = part.trim().split(/\s+as\s+/)
    const name = side === 'imported' ? pair[0] : pair.at(-1)
    return name ? [name] : []
  })

// Worked out once per build (`loginBudget` clears it as a build starts).
let signIn: ((id: string) => boolean) | undefined

/**
 * Whether the sign-in page uses a module, from the module graph as chunking starts. A barrel that
 * re-exports the module (`lucide-react` re-exports every icon) counts only through the names the
 * page imports from it; otherwise every icon of every page would count.
 */
function onSignInPage(id: string, ctx: Rolldown.ChunkingContext): boolean {
  signIn ??= signInModules(id, ctx)
  return signIn(id)
}

function signInModules(from: string, ctx: Rolldown.ChunkingContext) {
  const info = (id: string) => ctx.getModuleInfo(id)
  // Up from any module to the entry…
  let entry: string | undefined
  const seen = new Set([from])
  for (const queue = [from]; queue.length > 0 && !entry;) {
    const module = info(queue.shift()!)
    if (module?.isEntry) entry = module.id
    for (const by of [...(module?.importers ?? []), ...(module?.dynamicImporters ?? [])]) {
      if (seen.has(by)) continue
      seen.add(by)
      queue.push(by)
    }
  }
  // …then down through its static imports and the login route's.
  const page = new Set<string>()
  for (const stack = entry ? [entry] : []; stack.length > 0;) {
    const id = stack.pop()!
    if (page.has(id)) continue
    page.add(id)
    const module = info(id)
    stack.push(...(module?.importedIds ?? []))
    stack.push(...(module?.dynamicallyImportedIds ?? []).filter((next) => LOGIN_ROUTE.test(next)))
  }
  const imported = new Map<string, string[]>()
  const importsOf = (id: string) => {
    if (!imported.has(id)) {
      const code = info(id)?.code ?? ''
      imported.set(
        id,
        [...code.matchAll(IMPORT_LIST)].flatMap(([, l]) => listNames(l, 'imported')),
      )
    }
    return imported.get(id)!
  }
  // A module on the page imports it, or imports one of the names a barrel on the page offers it as.
  return (id: string) =>
    (info(id)?.importers ?? []).some((by) => {
      if (!page.has(by)) return false
      const offered = [...(info(by)?.code ?? '').matchAll(REEXPORT_LIST)]
        .filter(([, , spec = '']) => path.resolve(path.dirname(by), spec) === id)
        .flatMap(([, list]) => listNames(list, 'exported'))
      if (offered.length === 0) return true
      return (info(by)?.importers ?? []).some(
        (user) => page.has(user) && importsOf(user).some((name) => offered.includes(name)),
      )
    })
}

// What the sign-in page downloads before it renders (the entry, the login route and everything
// they import statically), gzipped, in kB. `entry:check` follows source imports and cannot see a
// chunk group pulling more code into these chunks, so the build measures the result and fails
// above the budget (356 kB before the vendor groups; 362 kB with passkey sign-in; 364 kB once the
// status lines loaded on demand; 370 kB as the app grew, until the shared icons of the signed-in
// pages, about 9 kB, left the sign-in page at 363 kB; 274 kB once the module registry loaded only
// when signed in; 281 kB with the query defaults' signal that aborts only on removal from the
// cache, `forQueryFn`, about 0.3 kB on top of 279.9: every query goes through it, the sign-in
// page's too; 258.3 kB once date-fns, about 14 kB, and the signed-in pages' error messages, about
// 8 kB, loaded only when signed in (measured on main with #755–#757), with the budget brought down
// to that plus about 2 kB to keep the saving). CI's web job builds every PR, so a change that crosses it fails there, not on the
// release. Raise it on purpose, with the reason in the commit, not to get a build through.
const LOGIN_BUDGET_KB = 260

// Code that loads once signed in, which the sign-in page must not import (a route file's loader
// does: it loads with the route tree). The build fails with the import chain.
const SIGNED_IN = [
  {
    test: /src[\\/](?:app[\\/]registry\.ts|modules[\\/][^\\/]+[\\/]manifest\.ts)$/,
    why: 'the module registry and the manifests, app/load-registry.ts',
  },
  {
    test: /src[\\/]lib[\\/]message-groups[\\/]errors\.gen\.ts$/,
    why: "the signed-in pages' error messages, loadSignedInErrors in lib/errors.ts",
  },
  {
    test: nodeModules('date-fns|@date-fns[\\/]tz'),
    why: "date-fns formats the signed-in pages' dates; the sign-in page shows none",
  },
]

/** How the entry or the login route imports a module statically, for an error message. */
function importChain(id: string, info: (id: string) => Rolldown.ModuleInfo | null): string {
  const next = new Map<string, string>()
  const queue = [id]
  for (let at = queue.shift(); at !== undefined; at = queue.shift()) {
    const module = info(at)
    if (module?.isEntry || LOGIN_ROUTE.test(at)) {
      const steps = [at]
      while (steps.at(-1) !== id) steps.push(next.get(steps.at(-1)!)!)
      return steps.map((step) => path.relative(import.meta.dirname, step)).join(' → ')
    }
    for (const by of module?.importers ?? []) {
      if (next.has(by)) continue
      next.set(by, at)
      queue.push(by)
    }
  }
  return id
}

// The Sentry source-map plugin (below) injects a debug-id snippet into every chunk: a UUID that
// does not compress, about 160 B gzip each and 8 kB over the sign-in page's 50 chunks. That is
// source-map plumbing, not app code, and the budget guards the code, so it is measured without
// (the real cost is in the build log of a build with the plugin: it is the plugin's own price).
const DEBUG_ID_SNIPPET =
  /\(function\(\)\{try\{var e=typeof globalThis[^\n]*?sentry-dbid-[0-9a-f-]{36}`\)\}catch\{\}\}\)\(\);|\n?\/\/# debugId=[0-9a-f-]{36}/g

function loginBudget(): Plugin {
  return {
    name: 'semestra:login-budget',
    apply: 'build',
    buildStart() {
      signIn = undefined
    },
    generateBundle(_options, bundle) {
      const chunks = Object.values(bundle).filter((file) => file.type === 'chunk')
      const byName = new Map(chunks.map((chunk) => [chunk.fileName, chunk]))
      const seen = new Set<string>()
      const visit = (name: string) => {
        if (seen.has(name) || !byName.has(name)) return
        seen.add(name)
        for (const next of byName.get(name)!.imports) visit(next)
      }
      for (const chunk of chunks) {
        if (chunk.isEntry || LOGIN_ROUTE.test(chunk.facadeModuleId ?? '')) {
          visit(chunk.fileName)
        }
      }
      for (const name of seen) {
        for (const id of Object.keys(byName.get(name)!.modules)) {
          const why = SIGNED_IN.find(({ test }) => test.test(id))?.why
          if (why) {
            this.error(
              `The sign-in page imports ${path.relative(import.meta.dirname, id)}, which loads ` +
                `once signed in (${why}): ${importChain(id, (at) => this.getModuleInfo(at))}`,
            )
          }
        }
      }
      let bytes = 0
      for (const name of seen) {
        const code = byName.get(name)!.code
        const bare = code.replace(DEBUG_ID_SNIPPET, '')
        if (bare.includes('_sentryDebugIds')) {
          this.warn(`${name}: the Sentry debug-id snippet has another shape; measured with it`)
        }
        bytes += gzipSync(bare, { level: 9 }).length
      }
      const kb = bytes / 1024
      this.info(
        `sign-in page JS: ${seen.size} files, ${kb.toFixed(1)} kB gzip (budget ${LOGIN_BUDGET_KB} kB)`,
      )
      if (kb > LOGIN_BUDGET_KB) {
        this.error(
          `The sign-in page loads ${kb.toFixed(1)} kB of JS (gzip), over the ${LOGIN_BUDGET_KB} kB budget in vite.config.ts. A chunk group in vendorGroups probably pulled code into the entry.`,
        )
      }
    },
  }
}

// Source maps for Sentry, only when a build has everything to upload them (a build environment
// variable, not Vite's .env files). The plugin turns on hidden maps, uploads them by debug id and
// keeps them out of dist (`delete`). Same release name as the SDK's (`app/sentry-client.ts`), so the
// release is not injected into the chunks (that renames the entry on every release). A Sentry that
// cannot be reached warns instead of failing the build.
const { SENTRY_AUTH_TOKEN, SENTRY_ORG, SENTRY_PROJECT, SENTRY_URL } = process.env
function sentrySourceMaps(): Plugin[] {
  if (!SENTRY_AUTH_TOKEN || !SENTRY_ORG || !SENTRY_PROJECT) return []
  return sentryVitePlugin({
    authToken: SENTRY_AUTH_TOKEN,
    org: SENTRY_ORG,
    project: SENTRY_PROJECT,
    ...(SENTRY_URL && { url: SENTRY_URL }),
    telemetry: false,
    release: { name: `semestra@${version}`, inject: false, setCommits: false, deploy: false },
    sourcemaps: { delete: true },
    errorHandler: (error) =>
      console.warn(`Source maps were not uploaded to Sentry: ${error.message}`),
  }) as Plugin[]
}

export default defineConfig({
  define: {
    // Shown on the settings "About" section.
    SEMESTRA_VERSION: JSON.stringify(version),
    SEMESTRA_BUILD_TIME: JSON.stringify(new Date().toISOString()),
  },
  resolve: { alias: { '@': path.resolve(import.meta.dirname, 'src') } },
  plugins: [
    // The router plugin must come before the React plugin. Tests next to route files are not routes.
    tanstackRouter({
      target: 'react',
      autoCodeSplitting: true,
      routeFileIgnorePattern: '\\.test\\.tsx?$',
    }),
    paraglideVitePlugin({
      project: './project.inlang',
      outdir: './src/paraglide',
      emitTsDeclarations: true,
      strategy: ['localStorage', 'preferredLanguage', 'baseLocale'],
    }),
    // React Compiler runs natively (Oxc's Rust port, `oxc-transform-react`) instead of through Babel.
    // `oxlint-disable … react-hooks/*` comments do not opt a function out: Babel's compiler only
    // reads `eslint-disable`, and the few effects that skip a dependency on purpose stay compiled.
    react({ compiler: { eslintSuppressionRules: [] } }),
    tailwindcss(),
    preloadFonts(),
    loginBudget(),
    viteStaticCopy({
      targets: ['cmaps', 'standard_fonts', 'wasm', 'iccs'].map((dir) => ({
        src: `${normalizePath(path.join(pdfjsDir, dir))}/*`,
        dest: `pdfjs/${dir}`,
        rename: { stripBase: true },
      })),
    }),
    // Last: it must see the final chunks.
    ...sentrySourceMaps(),
  ],
  build: {
    rolldownOptions: { output: { codeSplitting: { groups: vendorGroups } } },
  },
  server: { port: 5173 },
})
