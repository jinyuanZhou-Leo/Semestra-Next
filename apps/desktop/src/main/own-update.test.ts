import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Feed } from './feed.ts'
import { newFolder, publicKey, Releases } from './fixtures.ts'
import { OwnUpdate } from './own-update.ts'
import { findPlace, type Place } from './place.ts'

let releases: Releases
let root: string

beforeEach(async () => {
  releases = new Releases()
  await releases.start()
  root = newFolder()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => releases.stop())

/** Runs something that ends at once and leaves the app as it is. */
const place: Place = {
  name: 'staged',
  isFile: true,
  prepare: (download, staged) => Promise.resolve(writeFileSync(staged, readFileSync(download))),
  replacement: () => ({ command: process.execPath, args: ['--version'] }),
}
const start = (installed: string, where: Place | null = place) =>
  new OwnUpdate(join(root, 'app-update'), where, installed)
const log = () => join(root, 'app.log')

/** Publishes the version, with the app as it was changed in `shell`, and gets it. */
async function get(update: OwnUpdate, version: string, shell = version): Promise<boolean> {
  await releases.publish(version, { shell })
  const feed = new Feed(releases.url, publicKey, fetch, 'test')
  const offer = await feed.latest()
  if (!update.wants(offer)) return false
  await update.fetch(offer, feed, () => undefined, new AbortController().signal)
  return true
}

test('the new version takes over once, and is then the app', async () => {
  const update = start('1.0.0')
  expect(await update.replace(log())).toBe(false)
  expect(await get(update, '1.1.0')).toBe(true)
  // It waits for the next start as well.
  expect(start('1.0.0').ready).toBe('1.1.0')
  expect(await update.replace(log())).toBe(true)

  const after = start('1.1.0')
  expect([after.ready, after.byHand]).toEqual([null, null])
  expect(await get(after, '1.2.0', '1.1.0')).toBe(false)
})

test('one that did not take over is left to the user, until the app changes again', async () => {
  const update = start('1.0.0')
  await get(update, '1.1.0')
  await update.replace(log())

  const back = start('1.0.0')
  expect(back.ready).toBeNull()
  // The next release has the same app.
  expect(await get(back, '1.2.0', '1.1.0')).toBe(false)
  expect(back.byHand).toBe('1.1.0')
  expect(await get(back, '1.3.0')).toBe(true)
  expect(back.byHand).toBeNull()
})

test('a file changed since its download is not run', async () => {
  const update = start('1.0.0')
  await get(update, '1.1.0')
  writeFileSync(join(root, 'app-update/staged'), 'something else')
  expect(await update.replace(log())).toBe(false)
  expect([update.ready, update.byHand]).toEqual([null, '1.1.0'])
})

test('one that cannot be made ready is left to the user, not downloaded again', async () => {
  const update = start('1.0.0', { ...place, prepare: () => Promise.reject(new Error('damaged')) })
  await get(update, '1.1.0')
  expect([update.ready, update.byHand]).toEqual([null, '1.1.0'])
  expect(await get(update, '1.1.0')).toBe(false)
})

test('where the app cannot replace itself the user hears of the new one', async () => {
  const update = start('1.0.0', null)
  expect(await get(update, '1.1.0')).toBe(false)
  expect(update.byHand).toBe('1.1.0')
})

test('the version before is deleted, what is ready stays', async () => {
  const update = start('1.0.0')
  await get(update, '1.1.0')
  writeFileSync(join(root, 'app-update/old.download'), '')
  await update.clean()
  expect(existsSync(join(root, 'app-update/old.download'))).toBe(false)
  expect(update.ready).toBe('1.1.0')
})

// --- what puts it there, with small programs for the app ----------------------------------------

/** Runs `replacement` for an app that is just quitting; resolves with how it ended. */
async function replaceWith(where: Place, staged: string): Promise<number | null> {
  const up = join(root, 'app-update/up')
  const { command, args } = where.replacement(staged, up)
  const quitting = spawn('sleep', ['0.3'])
  const own = args.map((arg) => (arg === String(process.pid) ? String(quitting.pid) : arg))
  const helper = spawn(command, own, { stdio: 'ignore' })
  return new Promise((resolve) => helper.once('exit', resolve))
}

/** A program that notes its name; one that is well then says it is up and stays a moment. */
const program = (name: string, well: boolean) =>
  `#!/bin/sh\necho ${name} >> '${root}/started'\n` +
  (well ? `echo > '${root}/app-update/up'\nsleep 1\n` : 'exit 1\n')
const rmUp = () => rmSync(join(root, 'app-update/up'))
const started = () => readFileSync(join(root, 'started'), 'utf8').trim().split('\n')

function computer(platform: NodeJS.Platform, change: Partial<Parameters<typeof findPlace>[0]>) {
  const folder = join(root, 'app-update')
  mkdirSync(folder, { recursive: true })
  const none = { execPath: '/none/of/it', appImage: undefined, args: [], replace: '/none' }
  return findPlace({ platform, folder, ...none, ...change })
}

test('a package of the system, or an app it may not write to, is not replaced', () => {
  expect(computer('linux', {})).toBeNull()
  expect(computer('linux', { appImage: '/none/Semestra.AppImage' })).toBeNull()
  expect(computer('win32', { execPath: join(root, 'Semestra.exe') })).toBeNull()
  expect(computer('darwin', { execPath: '/Volumes/None/A.app/Contents/MacOS/A' })).toBeNull()
})

test.skipIf(process.platform === 'win32')('an AppImage gives way, and comes back', async () => {
  const appImage = join(root, 'Semestra.AppImage')
  const write = (path: string, name: string, well: boolean) => {
    writeFileSync(path, program(name, well))
    chmodSync(path, 0o755)
  }
  write(appImage, 'old', true)
  const replace = join(import.meta.dirname, '../replace/linux.sh')
  const where = computer('linux', { appImage, replace })!
  const staged = join(root, 'app-update/staged.AppImage')

  write(staged, 'new', true)
  expect(await replaceWith(where, staged)).toBe(0)
  expect(readFileSync(appImage, 'utf8')).toContain('echo new')

  rmUp()
  write(staged, 'broken', false)
  expect(await replaceWith(where, staged)).toBe(1)
  expect(readFileSync(appImage, 'utf8')).toContain('echo new')
  await expect.poll(started).toEqual(['new', 'broken', 'new'])
  expect(existsSync(`${appImage}.new`)).toBe(false)
})

test.runIf(process.platform === 'darwin')(
  'an app on a Mac gives way, and comes back',
  { timeout: 60_000 },
  async () => {
    const replace = join(root, 'replace')
    const source = join(import.meta.dirname, '../replace/mac.c')
    execFileSync('clang', ['-Wall', '-Werror', '-o', replace, source])
    const app = join(root, 'Semestra Test.app')
    /** Compiled: the system opens a script as an app only with a delay. */
    const write = (at: string, name: string, well: boolean) => {
      const contents = join(at, 'Contents')
      mkdirSync(join(contents, 'MacOS'), { recursive: true })
      writeFileSync(join(contents, 'MacOS/Test'), program(name, well))
      chmodSync(join(contents, 'MacOS/Test'), 0o755)
      const keys = {
        CFBundleExecutable: 'Test',
        CFBundleIdentifier: `cc.jyleo.test.t${Date.now()}`,
      }
      const list = Object.entries({ ...keys, CFBundlePackageType: 'APPL' })
        .map(([key, value]) => `<key>${key}</key><string>${value}</string>`)
        .join('')
      writeFileSync(
        join(contents, 'Info.plist'),
        `<plist version="1.0"><dict>${list}<key>LSBackgroundOnly</key><true/></dict></plist>`,
      )
      execFileSync('codesign', ['--force', '--sign', '-', at], { stdio: 'ignore' })
    }
    const nameOf = (at: string) =>
      /echo (\w+)/.exec(readFileSync(join(at, 'Contents/MacOS/Test'), 'utf8'))?.[1]
    write(app, 'old', true)
    const where = computer('darwin', { execPath: join(app, 'Contents/MacOS/Test'), replace })!
    const staged = join(root, 'app-update/staged')

    const next = join(root, 'next/Semestra Test.app')
    write(next, 'new', true)
    const zip = join(root, 'app-update/new.zip')
    execFileSync('ditto', ['-c', '-k', '--keepParent', next, zip])
    await where.prepare(zip, staged)
    expect(existsSync(zip)).toBe(false)
    expect(await replaceWith(where, staged)).toBe(0)
    expect([nameOf(app), nameOf(staged)]).toEqual(['new', 'old'])

    // `open` would go to the one still running, as it does for a user.
    const running = () => spawnSync('pgrep', ['-f', join(app, 'Contents/MacOS/Test')]).status === 0
    await expect.poll(running, { timeout: 10_000 }).toBe(false)
    rmUp()
    const broken = join(root, 'app-update/broken')
    write(broken, 'broken', false)
    expect(await replaceWith(where, broken)).toBe(1)
    expect([nameOf(app), nameOf(broken)]).toEqual(['new', 'broken'])
    await expect.poll(started).toEqual(['new', 'broken', 'new'])
  },
)
