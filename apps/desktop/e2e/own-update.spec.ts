import { execFileSync, spawn, spawnSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron, expect, test } from '@playwright/test'
import { Feed } from './feed.ts'

/**
 * The app itself, installed as users install it, becomes the next version of itself (M19 §5).
 * `installed.mjs` builds both.
 */

const OUT = join(import.meta.dirname, '../out')
const NEXT = '999.0.0'
const { platform } = process

let feed: Feed
/** Where the app is installed, and where its data is. */
let folder: string
let root: string

test.beforeEach(async () => {
  feed = new Feed()
  await feed.start()
  // On macOS 26 `open` garbles such letters in what it hands on from the environment, by which only
  // tests say where the data is. Where the app is, it has to get right.
  const letters = platform === 'darwin' ? ['安装 1%', 'data'] : ['installed', '课程 1%']
  folder = mkdtempSync(join(tmpdir(), `semestra ${letters[0]}-`))
  root = mkdtempSync(join(tmpdir(), `semestra ${letters[1]}-`))
})

// oxlint-disable-next-line no-empty-pattern -- Playwright reads the pattern
test.afterEach(async ({}, info) => {
  const log = join(root, 'logs/app.log')
  if (info.status !== info.expectedStatus && existsSync(log)) {
    console.log(readFileSync(log, 'utf8').slice(-6000))
    console.log(readJson('app-update/state.json'), 'up:', up())
    if (platform === 'darwin') explain()
  }
  quit()
  await expect.poll(running).toBe(false)
  if (platform === 'win32') {
    for (const name of Object.keys(own())) {
      spawnSync('reg', ['delete', 'HKCU\\Environment', '/v', name, '/f'])
    }
  }
  feed.stop()
  for (const one of [folder, root, feed.folder]) {
    rmSync(one, { recursive: true, force: true, maxRetries: 5 })
  }
})

/** What macOS made of opening the app, which the app cannot tell. */
function explain(): void {
  const screens = join(OUT, 'e2e-screens')
  mkdirSync(screens, { recursive: true })
  spawnSync('screencapture', ['-x', join(screens, 'darwin-own-update.png')])
  console.log(readdirSync(tmpdir()).filter((name) => name.startsWith('semestra ')))
  const processes = execFileSync('ps', ['-axo', 'pid,ppid,stat,etime,command'], {
    encoding: 'utf8',
  })
  const about = /Semestra Test|open -W|UserNotificationCenter|CoreServicesUIAgent/
  console.log(
    processes
      .split('\n')
      .filter((line) => about.test(line))
      .join('\n'),
  )
  const said =
    'eventMessage CONTAINS "Semestra Test" OR eventMessage CONTAINS "cc.jyleo.semestra.test"'
  const { stdout } = spawnSync(
    'log',
    ['show', '--last', '4m', '--style', 'compact', '--predicate', said],
    { encoding: 'utf8', maxBuffer: 1 << 28 },
  )
  const lines = stdout.split('\n').map((line) => line.slice(0, 300))
  console.log([...lines.slice(0, 120), '…', ...lines.slice(-40)].join('\n'))
}

const own = () => ({
  SEMESTRA_DESKTOP_DATA: root,
  SEMESTRA_TEST_FEED: feed.url,
  SEMESTRA_TEST_KEY: feed.publicKey,
})

/** Installs this version; the program to start. */
function install(): string {
  if (platform === 'darwin') {
    const app = join(folder, 'Semestra Test.app')
    execFileSync('ditto', [join(OUT, 'installed/mac-arm64/Semestra Test.app'), app])
    return join(app, 'Contents/MacOS/Semestra Test')
  }
  if (platform === 'win32') {
    // The installer opens the app through the Explorer, which has the user's environment.
    for (const [name, value] of Object.entries(own())) execFileSync('setx', [name, value])
    const installer = join(OUT, 'installed/Semestra-win-x64.exe')
    const { status } = spawnSync(installer, ['/S', `/D=${folder}`], {
      windowsVerbatimArguments: true,
    })
    expect(status).toBe(0)
    return join(folder, 'Semestra Test.exe')
  }
  const app = join(folder, 'Semestra.AppImage')
  copyFileSync(join(OUT, 'installed/Semestra-linux-x86_64.AppImage'), app)
  chmodSync(app, 0o755)
  return app
}

/** What the app's processes have in their command line. */
const mark = () => (platform === 'darwin' ? folder : '/tmp/.mount_Semest')

function running(): boolean {
  if (platform !== 'win32') return spawnSync('pgrep', ['-f', mark()]).status === 0
  const list = execFileSync('tasklist', ['/FI', 'IMAGENAME eq Semestra Test.exe', '/NH'])
  return list.includes('Semestra')
}

function quit(): void {
  if (platform === 'win32') spawnSync('taskkill', ['/IM', 'Semestra Test.exe', '/T', '/F'])
  else spawnSync('pkill', ['-f', mark()])
}

function readJson(name: string): Record<string, unknown> | null {
  const path = join(root, name)
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null
}
/** The version that last showed its window, or was closed. */
const up = () => {
  const path = join(root, 'app-update/up')
  return existsSync(path) ? readFileSync(path, 'utf8') : null
}

const args = platform === 'linux' ? ['--no-sandbox'] : []

/** This version, running, with the next one downloaded. */
async function withUpdate(program: string, env: Record<string, string>) {
  await feed.publish(feed.version)
  const app = await _electron.launch({ executablePath: program, args, env })
  const page = await app.firstWindow()
  await expect(page).toHaveURL(/\/onboarding/, { timeout: 300_000 })
  await feed.publish(NEXT, undefined, join(OUT, 'installed-next'))
  const status = () =>
    page.evaluate(async () => {
      const desktop = window.semestraDesktop!
      const { update } = await desktop.state()
      if (update.status === 'none') void desktop.checkForUpdate()
      return update.status
    })
  await expect.poll(status, { timeout: 300_000 }).toBe('ready')
  expect(readJson('app-update/state.json')).toMatchObject({ staged: { version: NEXT } })
  return { app, page }
}

test('restarting brings the new version of the app itself', async () => {
  const program = install()
  const env = { ...(process.env as Record<string, string>), ...own() }
  const { page } = await withUpdate(program, env)
  await page.evaluate(() => void window.semestraDesktop!.restart())
  await expect.poll(up, { timeout: 180_000 }).toBe(NEXT)
  expect(running()).toBe(true)
  expect(readJson('app-update/state.json')).toMatchObject({ tried: null, refused: null })
  // And with it the rest of that version.
  const components = () => readJson('components/state.json')
  await expect.poll(components, { timeout: 120_000 }).toMatchObject({ current: { version: NEXT } })
})

for (const at of ['load', 'open']) {
  test(`one that fails (${at}) gives way to the version before`, async () => {
    test.skip(platform === 'win32', 'its installer has removed the one before')
    const program = install()
    const broken = { SEMESTRA_TEST_BROKEN: NEXT, SEMESTRA_TEST_BROKEN_AT: at }
    const env = { ...(process.env as Record<string, string>), ...own(), ...broken }
    const { app } = await withUpdate(program, env)
    await app.close()
    await expect.poll(running).toBe(false)
    rmSync(join(root, 'app-update/up'))

    // It takes over when the user opens the app the next time.
    spawn(program, args, { env, detached: true, stdio: 'ignore' }).unref()
    await expect.poll(up, { timeout: 180_000 }).toBe(feed.version)
    expect(running()).toBe(true)
    expect(readJson('app-update/state.json')).toMatchObject({ tried: null, refused: NEXT })
    const log = readFileSync(join(root, 'logs/app.log'), 'utf8')
    expect(log).toContain('cannot start Error: broken')
    expect(log).toContain('going back')
  })
}
