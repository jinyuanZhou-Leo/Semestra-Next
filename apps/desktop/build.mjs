/**
 * Builds the app's own code into `dist/`: `node build.mjs [--test | --dev | --packed]`.
 *
 * - nothing: what is released; updates come from the project's releases.
 * - `--test`: the same code, with the place and key of its updates taken from the environment
 *   when it runs (`e2e/`).
 * - `--dev`: runs the server and the web build of this repository (`dev.mjs`).
 * - `--packed`: for `pack/installer.ts`, which says what: carries the one release it runs.
 */
import { execFile } from 'node:child_process'
import { copyFile, mkdir, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { build } from 'esbuild'

const here = import.meta.dirname
const dist = join(here, 'dist')
const mode = process.argv[2]

const RELEASES = 'https://github.com/jinyuanZhou-Leo/Semestra-Next/releases'

async function constants() {
  const repository = JSON.stringify(mode === '--dev' ? resolve(here, '../..') : null)
  const { PACKED_BUILD, PACKED_KEY } = process.env
  if (mode === '--packed') {
    return {
      FEED: 'null',
      PUBLIC_KEY: JSON.stringify(PACKED_KEY),
      REPOSITORY: repository,
      PACKED: JSON.stringify(PACKED_BUILD),
    }
  }
  if (mode === '--test') {
    return {
      FEED: 'process.env.SEMESTRA_TEST_FEED',
      PUBLIC_KEY: 'process.env.SEMESTRA_TEST_KEY',
      REPOSITORY: repository,
      PACKED: 'null',
    }
  }
  const key = mode === '--dev' ? '' : await readFile(join(here, 'release-key.pub'), 'utf8')
  return {
    FEED: JSON.stringify(RELEASES),
    PUBLIC_KEY: JSON.stringify(key),
    REPOSITORY: repository,
    PACKED: 'null',
  }
}

const cli = createRequire(import.meta.url).resolve('@tailwindcss/cli/package.json')
const tailwind = join(dirname(cli), 'dist/index.mjs')

/**
 * Tests never get at the data of the person whose computer it is, also when the system starts the
 * app; and one version can be told to fail, before it is ready or while it opens its window
 * (`e2e/own-update.spec.ts`).
 */
const ONLY_TESTS =
  mode === '--test'
    ? `const { SEMESTRA_DESKTOP_DATA, SEMESTRA_TEST_BROKEN, SEMESTRA_TEST_BROKEN_AT } = process.env;
if (!SEMESTRA_DESKTOP_DATA) process.exit(1);
if (SEMESTRA_TEST_BROKEN === require('../package.json').version) {
  const { app, Menu } = require('electron');
  const broken = () => { throw new Error('broken') };
  if (SEMESTRA_TEST_BROKEN_AT === 'load') app.requestSingleInstanceLock = broken;
  else Menu.setApplicationMenu = broken;
}`
    : ''

const shared = { bundle: true, sourcemap: 'linked', legalComments: 'none', logLevel: 'warning' }

await rm(dist, { recursive: true, force: true })
/** The app's own pages, each a folder of `src/`. */
const PAGES = ['start', 'about']
for (const page of PAGES) await mkdir(join(dist, page), { recursive: true })
/** What puts a new version of the app in its place on macOS (`src/replace`), outside `app.asar`. */
async function compileReplace() {
  if (process.platform !== 'darwin' || mode === '--dev') return
  const source = join(here, 'src/replace/mac.c')
  const flags = ['-Os', '-Wall', '-Werror', '-arch', 'arm64', '-mmacosx-version-min=14.0']
  await promisify(execFile)('clang', [...flags, '-o', join(dist, 'replace'), source])
}

await Promise.all([
  compileReplace(),
  copyFile(join(here, 'src/replace/linux.sh'), join(dist, 'replace.sh')),
  build({
    ...shared,
    entryPoints: [join(here, 'src/main/main.ts')],
    outfile: join(dist, 'main.js'),
    platform: 'node',
    format: 'esm',
    target: 'node24',
    external: ['electron'],
    // Some packages are CommonJS and ask for Node's own modules with `require`.
    banner: {
      js:
        "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" +
        ONLY_TESTS,
    },
    define: await constants(),
  }),
  build({
    ...shared,
    entryPoints: [join(here, 'src/preload.ts')],
    outfile: join(dist, 'preload.cjs'),
    platform: 'browser',
    format: 'cjs',
    external: ['electron'],
  }),
  ...PAGES.flatMap((page) => [
    build({
      ...shared,
      entryPoints: [join(here, `src/${page}/${page}.ts`), join(here, `src/${page}/${page}.css`)],
      outdir: join(dist, page),
      format: 'esm',
      // The start page has React in it (the web app's progress bar).
      minify: true,
      define: { 'process.env.NODE_ENV': '"production"' },
    }),
    copyFile(join(here, `src/${page}/index.html`), join(dist, page, 'index.html')),
    copyFile(join(here, '../web/public/icons/icon.svg'), join(dist, page, 'icon.svg')),
  ]),
  // The styles of that progress bar.
  promisify(execFile)(process.execPath, [
    tailwind,
    '--input',
    join(here, '../web/src/desktop-start/progress.css'),
    '--output',
    join(dist, 'start/progress.css'),
    '--minify',
  ]),
  ...['tray.png', 'tray@2x.png', 'trayTemplate.png', 'trayTemplate@2x.png'].map((icon) =>
    copyFile(join(here, 'assets', icon), join(dist, icon)),
  ),
])
