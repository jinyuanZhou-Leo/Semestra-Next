import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { UpdateState } from '@semestra/desktop-bridge'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Components } from './components.ts'
import { download } from './download.ts'
import { newFolder, publicKey, Releases } from './fixtures.ts'
import { BadManifest } from './release.ts'
import { NeedsInstaller, Updater } from './updater.ts'

let releases: Releases
let root: string
let states: UpdateState[]

beforeEach(async () => {
  releases = new Releases()
  await releases.start()
  root = newFolder()
  states = []
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

afterEach(() => releases.stop())

function updater(components: Components, target = 'test'): Updater {
  const feed = { url: releases.url, publicKey }
  return new Updater(feed, components, fetch, target, (state) => states.push(state))
}

/** An app that already runs `version`. */
async function running(version: string): Promise<Components> {
  await releases.publish(version)
  const components = new Components(root)
  components.started(await updater(components).first(false, () => undefined))
  releases.asked.length = 0
  return components
}

const check = (components: Components, localAi = false) =>
  updater(components).check(localAi, 'https://installer')

test('the first start downloads and unpacks the latest version', async () => {
  await releases.publish('1.0.0')
  const components = new Components(root)
  const shares: number[] = []
  const release = await updater(components).first(false, (share) => shares.push(share))
  expect(
    readFileSync(join(components.directory('app', release.app), 'web/index.html'), 'utf8'),
  ).toBe('1.0.0')
  expect(components.complete(release)).toBe(true)
  expect(components.has('localAi', release.localAi)).toBe(false)
  expect(shares).toEqual(shares.toSorted((a, b) => a - b))
  expect(shares.at(-1)).toBe(1)
})

test('a new version waits for the next start and shares what did not change', async () => {
  const components = await running('1.0.0')
  await releases.publish('1.1.0')
  await check(components)
  expect(states.at(-1)).toEqual({ status: 'ready', version: '1.1.0' })
  expect(components.current?.version).toBe('1.0.0')
  // The unpacked Python is the same: only the app's own part was downloaded.
  expect(releases.asked.filter((path) => path.startsWith('/download'))).toEqual([
    '/download/v1.1.0/app.tar.zst',
  ])

  // The next start of the app reads it from the disk, and then the old one goes.
  const later = new Components(root)
  expect(later.next?.version).toBe('1.1.0')
  later.started(later.next!)
  await later.clean(false)
  expect(later.next).toBeNull()
  expect(readdirSync(root).filter((name) => name.startsWith('app-'))).toHaveLength(1)
})

test('nothing is downloaded again when this is the latest version, or an older one is published', async () => {
  const components = await running('1.1.0')
  await check(components)
  await releases.publish('1.0.0')
  await check(components)
  expect(states.filter(({ status }) => status !== 'checking')).toEqual([
    { status: 'none' },
    { status: 'none' },
  ])
})

test('a version that did not start here is not offered again, the one after it is', async () => {
  const components = await running('1.0.0')
  components.refuse('1.1.0')
  await releases.publish('1.1.0')
  await check(components)
  expect(states.at(-1)).toEqual({ status: 'none' })
  await releases.publish('1.1.1')
  await check(components)
  expect(states.at(-1)).toEqual({ status: 'ready', version: '1.1.1' })
})

test('local AI is downloaded with an update only while it is on', async () => {
  const components = await running('1.0.0')
  await releases.publish('1.1.0')
  await check(components, true)
  expect(components.has('localAi', components.next!.localAi)).toBe(true)
})

test('an update for a newer app sends the user to the installer', async () => {
  const components = await running('1.0.0')
  await releases.publish('2.0.0', { protocol: 999 })
  await check(components)
  expect(states.at(-1)).toEqual({
    status: 'installer',
    version: '2.0.0',
    url: 'https://installer',
  })
  await expect(updater(new Components(newFolder())).first(false, () => undefined)).rejects.toThrow(
    NeedsInstaller,
  )
})

test('a manifest changed after it was signed is not used', async () => {
  await releases.publish('1.0.0')
  const path = join(releases.folder, 'latest/download/desktop.json')
  writeFileSync(path, readFileSync(path, 'utf8').replace('1.0.0', '1.0.1'))
  await expect(updater(new Components(root)).latest()).rejects.toThrow(BadManifest)
})

test('an archive other than the one the manifest names is not unpacked', async () => {
  await releases.publish('1.0.0')
  const path = join(releases.folder, 'download/v1.0.0/app.tar.zst')
  const body = readFileSync(path)
  body[body.length - 1]! ^= 1
  writeFileSync(path, body)
  const components = new Components(root)
  await expect(updater(components).first(false, () => undefined)).rejects.toThrow('the manifest')
  expect(readdirSync(root)).toEqual([])
})

test('an interrupted download goes on where it stopped', async () => {
  const pack = await releases.pack('1.0.0', 'app.tar.zst', { 'a.txt': 'text' })
  const whole = readFileSync(join(releases.folder, 'download/v1.0.0/app.tar.zst'))
  const path = join(root, 'archive')
  writeFileSync(path, whole.subarray(0, 50))
  const url = `${releases.url}/download/v1.0.0/app.tar.zst`
  await download(fetch, url, pack, path, () => undefined)
  expect(releases.asked).toEqual(['/download/v1.0.0/app.tar.zst from 50'])
  expect(readFileSync(path)).toEqual(whole)
})
