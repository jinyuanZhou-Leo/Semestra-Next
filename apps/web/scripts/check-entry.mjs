// Keeps the first load small (M00 §4.1). `src/app/registry.ts` imports every module manifest, so
// whatever a manifest imports statically, directly or through other files, is downloaded and
// parsed before any signed-in page can show (the sign-in page loads none of it: see
// `app/load-registry.ts` and `loginBudget` in vite.config.ts). One import of a barrel file once
// pulled the whole settings framework and its drag-and-drop library in.
//
// This walks the static imports from the registry (`import()` and `import type` do not count) and
// fails when they reach something that must load on demand, printing the chain of imports that got
// there. The fix is nearly always one of:
//   - load the component with `preloadable()` (`src/app/extensions.ts`);
//   - import the constant or small function from a file of its own, not from a component's file
//     or a barrel (`@/app/settings` → `@/app/settings/rows`).
// When something does belong in the first load, add it to a list below and say why.
//
// It also walks from every page and card, failing when they reach what only a click shows (a
// dialog, a file's preview, Mermaid): see `clickOnly` below.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { transform } from 'oxc-transform-react'

const src = path.resolve(import.meta.dirname, '../src')
const entry = 'app/registry.ts'

// Packages the first load may use. A package missing here is either heavy (charts, tables, the
// editor, PDF, drag and drop: load what uses it on demand) or new to the first load (add it).
const packages = new Set([
  '@base-ui/react',
  '@date-fns/tz',
  '@semestra/api-client',
  // Types and a few constants.
  '@semestra/desktop-bridge',
  '@tanstack/react-query',
  '@tanstack/react-router',
  'class-variance-authority',
  'cn',
  'date-fns',
  'lucide-react',
  'react',
  'react-hotkeys-hook',
  'semver',
  // Named imports of single icons (a provider's logo).
  'simple-icons',
  'sonner',
])

// shadcn components the first load may use; each one brings its Base UI primitive with it.
const ui = new Set([
  'alert-dialog',
  'badge',
  'button',
  'checkbox',
  'dropdown-menu',
  'field',
  'input',
  'item',
  'label',
  'select',
  'separator',
  // One icon: the pending state of buttons in cells other modules add to tables (the gradebook's
  // feedback column), which manifests reference directly.
  'spinner',
  'textarea',
  'toggle',
  'toggle-group',
  'tooltip',
])

// Parts of the app that load on demand, as a whole.
const onDemand = [
  [
    /^app\/settings\/(?!rows\.tsx$|choice\.tsx$|use-settings-dialog\.ts$)/,
    'the settings framework (rows.tsx, choice.tsx and use-settings-dialog.ts are the light parts)',
  ],
  [
    /^app\/(host|board|commands)\/(.*\.tsx|index\.ts)$/,
    'the app shell (host, board, command palette)',
  ],
  [/^modules\/academics\/shell\/.*\.tsx$/, 'the desktop shell'],
  [/^modules\/[^/]+\/(pages|settings|mobile)\//, 'a page, settings section or phone page'],
]

const IMPORT = /(?:^|[\n;])\s*(?:import|export)\s(?:[^'"()]*?\sfrom\s*)?['"]([^'"]+)['"]/g

function resolve(from, spec) {
  const base = spec.startsWith('@/')
    ? path.join(src, spec.slice(2))
    : path.resolve(path.dirname(from), spec)
  for (const file of [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]) {
    if (existsSync(file) && statSync(file).isFile()) return file
  }
  return null
}

const rel = (file) => path.relative(src, file).split(path.sep).join('/')
const failures = []
const DYNAMIC = /import\(\s*['"]([^'"]+)['"]\s*\)/g

/**
 * Walks the static imports from `roots`, failing on what `blocked` names (a pattern, or a
 * function of the file's name and path, and what it is part of) and on the packages `blockedPackages` names; it does not go into files in `loaded`
 * (the first load, checked already). With `firstLoad`, the packages and shadcn components are checked against the lists
 * above too. `follow(file, code)` names more files to walk from a file reached (as on-demand
 * roots of their own).
 */
async function walk(
  roots,
  {
    blocked,
    blockedPackages = [],
    firstLoad = false,
    follow = () => [],
    loaded = new Set(),
    skip = [],
  },
) {
  /** Each file reached, with the file that imported it first. */
  const parents = new Map()
  const chain = (file) => {
    const steps = []
    for (let at = file; at; at = parents.get(at)) steps.push(rel(at))
    return steps.reverse().join('\n      → ')
  }
  const queue = roots.map((root) => [root, null])
  while (queue.length > 0) {
    const [file, parent] = queue.shift()
    if (parents.has(file) || loaded.has(file) || skip.some((pattern) => pattern.test(rel(file))))
      continue
    parents.set(file, parent)
    const name = rel(file)
    const part = blocked.find(([pattern]) =>
      typeof pattern === 'function' ? pattern(name, file) : pattern.test(name),
    )
    if (part) {
      failures.push(`${name} is part of ${part[1]}:\n      ${chain(file)}`)
      continue
    }
    if (firstLoad && name.startsWith('ui/') && !ui.has(name.slice(3).replace(/\.tsx?$/, ''))) {
      failures.push(`${name} is not among the components of the first load:\n      ${chain(file)}`)
      continue
    }
    if (!/\.tsx?$/.test(file)) continue
    // Stripping the types drops `import type` and type-only names, as the bundler does.
    const { code } = await transform(file, readFileSync(file, 'utf8'), {})
    for (const to of follow(file, code)) queue.push([to, file])
    for (const [, spec] of code.matchAll(IMPORT)) {
      if (spec.startsWith('.') || spec.startsWith('@/')) {
        // Compiled messages are per-message modules; the bundler keeps the ones used.
        if (spec.startsWith('@/paraglide/')) continue
        const to = resolve(file, spec)
        if (to) queue.push([to, file])
        else failures.push(`${name} imports ${spec}, which was not found`)
        continue
      }
      const shut = blockedPackages.find(([pattern]) => pattern.test(spec))
      if (shut) {
        failures.push(`${spec} is ${shut[1]}:\n      ${chain(file)}`)
        continue
      }
      if (!firstLoad) continue
      const pkg = spec
        .split('/')
        .slice(0, spec.startsWith('@') ? 2 : 1)
        .join('/')
      if (!packages.has(pkg)) {
        packages.add(pkg)
        failures.push(
          `${pkg} is not among the packages of the first load:\n      ${chain(file)}\n      → ${spec}`,
        )
      }
    }
  }
  return new Set(parents.keys())
}

const firstLoad = await walk([path.join(src, entry)], { blocked: onDemand, firstLoad: true })

// Status lines (`statusItems`) load with the signed-in shell, and a line's panel as soon as the
// line shows (an LMS sync line shows whenever the Program is bound): neither may bring a settings
// section, a page or the settings framework with it. A constant they share with one (an error's
// label) goes in a file of its own.
const linesBlocked = onDemand.filter(([pattern]) => !pattern.test('app/host/StatusBar.tsx'))
const lineRoots = []
for (const manifest of readdirSync(path.join(src, 'modules'), { withFileTypes: true })) {
  const file = path.join(src, 'modules', manifest.name, 'manifest.ts')
  if (!manifest.isDirectory() || !existsSync(file)) continue
  const { code } = await transform(file, readFileSync(file, 'utf8'), {})
  for (const [, spec] of code.matchAll(/load:\s*\(\)\s*=>\s*import\(\s*['"]([^'"]+)['"]/g)) {
    const to = resolve(file, spec)
    if (to) lineRoots.push(to)
    else failures.push(`${rel(file)} loads a status line from ${spec}, which was not found`)
  }
}
const lineFiles = new Set(lineRoots)
const lines = await walk(lineRoots, {
  blocked: linesBlocked,
  // A line's panel (`preloadable(() => import(...))` in the line's own file).
  follow: (file, code) =>
    lineFiles.has(file)
      ? [...code.matchAll(DYNAMIC)].flatMap(([, spec]) => resolve(file, spec) ?? [])
      : [],
})

// Only these routes: the Program layout, `$page`, and a term's or course's page and overview. They
// are what a phone loads for any address under a Program. The other routes (academics, terms/new,
// assistant, settings) are desktop screens a phone shows only as "open on a computer", and they do
// import the shell's parts on purpose, so they stay out of this check.
// The Program, term and course routes serve phones and desktops. A phone downloads a route's
// code before it shows its own shell, so the desktop shell, the card boards and the scope views
// must stay out of what the routes import statically: they load with `preloadable()`, on desktop
// only (M17).
const routesBlocked = [
  [/^modules\/academics\/shell\/.*\.tsx$/, 'the desktop shell'],
  [/^app\/(board|host)\/.*\.tsx$/, 'the card boards or the desktop host'],
]
const routeRoots = readdirSync(path.join(src, 'routes'))
  .filter((name) => /^_authed\.p\.\$programId(\.(\$page|[tc]\.[^.]+\.[^.]+))?\.tsx$/.test(name))
  .map((name) => path.join(src, 'routes', name))
const routeFiles = await walk(routeRoots, { blocked: routesBlocked })

// What only a click shows (a dialog, a file's preview, a card's new row, a diagram in an answer)
// stays out of what pages and cards import statically: it loads with `preloadable()`, the opener
// preloads it on hover or focus, and it mounts the first time it is needed (CLAUDE.md). Otherwise
// every visit to the page downloads it before the page can show. The roots are each page, card
// and Sem panel a manifest names (`pages`, `cards`, `assistant`), the Program's own routes (Sem,
// terms and courses, onboarding) and what they load, Sem's answer renderer (loaded with the
// first answer, and while idle) and the command palette (loaded while idle).
const OVERLAY = /from\s*['"]@\/ui\/(dialog|alert-dialog|sheet|drawer|popover)['"]/
const CONFIRM = /from\s*['"]@\/components\/ConfirmDialog['"]/
/**
 * A confirmation: `ConfirmDialog`, or a dialog that only fills one in (`DeleteTermDialog`,
 * `SignOutDialog`). It is a few lines on top of what nearly every page has already, so it may
 * come with the page.
 */
function confirmation(name, file) {
  if (name === 'components/ConfirmDialog.tsx') return true
  const text = readFileSync(file, 'utf8')
  return CONFIRM.test(text) && !OVERLAY.test(text)
}
const clickOnly = [
  // A dialog opens on a click.
  [(name, file) => /Dialogs?\.tsx$/.test(name) && !confirmation(name, file), 'a dialog'],
  [/^modules\/plugin-canvas-tab\/views\/FilePreview\.tsx$/, "the Canvas tab's file preview"],
  [/^modules\/assistant\/components\/EditForm\.tsx$/, "the fields of Sem's proposed change"],
  [
    /^modules\/tasks\/components\/NewTaskRow\.tsx$/,
    "a card's new task row",
    // The To-do page shows its new row at once.
    /^modules\/tasks\/pages\/TasksPage\.tsx$/,
  ],
]
const clickOnlyPackages = [
  [
    /^(mermaid|@streamdown\/mermaid)(\/|$)/,
    'Mermaid, for diagrams in answers (`assistant/components/lazy-mermaid.ts`)',
  ],
  [/^modern-screenshot(\/|$)/, "the calendar's picture export"],
  [
    /^pinyin-pro(\/|$)/,
    'the pinyin dictionary, loaded when the palette or a Sem menu opens (`app/commands/pinyin.ts`)',
  ],
]

/** The `import()`s in the top-level `key: [...]` or `key: {...}` of a manifest. */
function manifestImports(file, text, key) {
  const start = text.search(new RegExp(`\\n  ${key}: [[{]`))
  if (start < 0) return []
  const open = text.indexOf(text[text.indexOf(':', start) + 2], start)
  const close = { '[': ']', '{': '}' }[text[open]]
  let depth = 0
  for (let at = open; at < text.length; at++) {
    if (text[at] === text[open]) depth++
    else if (text[at] === close && --depth === 0) {
      return [...text.slice(open, at).matchAll(DYNAMIC)].map(([, spec]) => {
        const to = resolve(file, spec)
        if (!to) failures.push(`${rel(file)} loads ${spec}, which was not found`)
        return to
      })
    }
  }
  return []
}

const viewRoots = []
for (const entry of readdirSync(path.join(src, 'modules'), { withFileTypes: true })) {
  const file = path.join(src, 'modules', entry.name, 'manifest.ts')
  if (!entry.isDirectory() || !existsSync(file)) continue
  const text = readFileSync(file, 'utf8')
  for (const key of ['pages', 'cards', 'assistant']) {
    viewRoots.push(...manifestImports(file, text, key))
  }
}
// The card board, which the host renders for the pages that are one (`PageContribution.board`).
viewRoots.push(path.join(src, 'app/board/Board.tsx'))
// The Program's routes other than its layout (the desktop shell) and settings, with what they
// load on demand (the terms and courses page).
for (const name of readdirSync(path.join(src, 'routes'))) {
  if (/^_authed\.(onboarding|p\.\$programId\..+)\.tsx$/.test(name) && !/\.settings\./.test(name)) {
    const file = path.join(src, 'routes', name)
    viewRoots.push(file)
    for (const [, spec] of readFileSync(file, 'utf8').matchAll(DYNAMIC)) {
      viewRoots.push(resolve(file, spec))
    }
  }
}
viewRoots.push(path.join(src, 'modules/assistant/components/Response.tsx'))
// The command palette, loaded on desktop while idle (`app/commands/CommandCenter.tsx`).
viewRoots.push(path.join(src, 'app/commands/CommandPalette.tsx'))
const views = new Set()
for (const root of new Set(viewRoots.filter(Boolean))) {
  const name = rel(root)
  const reached = await walk([root], {
    blocked: clickOnly.filter(([, , shownBy]) => !shownBy?.test(name)),
    blockedPackages: clickOnlyPackages,
    loaded: firstLoad,
    // The desktop shell around the page (the terms and courses page renders it itself) is
    // downloaded once for every page, not with this one.
    skip: [/^modules\/academics\/shell\//, /^app\/host\//],
  })
  for (const file of reached) views.add(file)
}

if (failures.length > 0) {
  console.error(
    `The module manifests pull code into the first load, or the status lines into theirs, ` +
      `that should load on demand (or the Program routes pull in the desktop shell, or a page ` +
      `or card what only a click shows) ` +
      `(${failures.length}). Load it with preloadable(), or import the constant from a file of ` +
      `its own; see the top of scripts/check-entry.mjs.\n\n  ${failures.join('\n\n  ')}`,
  )
  process.exit(1)
}
console.log(
  `First load: ${firstLoad.size} files reached from the module manifests, none on-demand. ` +
    `Status lines and their panels: ${lines.size} files, none from settings or pages. ` +
    `Program routes: ${routeFiles.size} files, none from the desktop shell. ` +
    `Pages and cards: ${views.size} files, none shown only by a click.`,
)
