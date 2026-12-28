import { execFile } from 'node:child_process'
import { accessSync, constants, copyFileSync, existsSync, statSync } from 'node:fs'
import { rename, rm } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** What to run, once the app is about to quit, for the new version to take its place. */
export interface Replacement {
  command: string
  args: string[]
}

/** What was downloaded is not an app this computer takes; anything else may pass (a full disk). */
export class Unusable extends Error {}

/** What the new version, and what puts it there, tell each other. */
export interface Exchange {
  version: string
  /** The file the new version writes its version to once it is up. */
  up: string
  /** The file that says why the old version is still there. */
  outcome: string
}

/** How the app is installed on this computer, where it can put a new version in its own place. */
export interface Place {
  /** Makes what was downloaded ready to take over: `staged` is there afterwards. */
  prepare(download: string, staged: string): Promise<void>
  /** Rejects with `Unusable` when `staged` is not whole. For a file its hash says so. */
  verify?(staged: string): Promise<void>
  replacement(staged: string, exchange: Exchange): Replacement
  /** What `staged` is called; the downloaded file itself where `isFile`. */
  name: string
  isFile: boolean
}

interface Computer {
  platform: NodeJS.Platform
  execPath: string
  /** The AppImage it runs from. */
  appImage: string | undefined
  /** What it was started with. */
  args: readonly string[]
  /** Where new versions are kept until then. */
  folder: string
  /** `replace`, for this system (`src/replace`). */
  replace: string
}

/** null where the user has to install it: from a package of the system, or where it may not write. */
export function findPlace(computer: Computer): Place | null {
  try {
    if (computer.platform === 'darwin') return onMac(computer)
    if (computer.platform === 'win32') return onWindows(computer)
    return onLinux(computer)
  } catch {
    return null // somewhere it may not write
  }
}

/** Also an app on macOS, whose `app.asar` Electron's own `fs` takes for a folder. */
export async function remove(path: string): Promise<void> {
  if (process.platform === 'darwin') await run('/bin/rm', ['-rf', path])
  else await rm(path, { recursive: true, force: true }).catch(console.error) // still in use
}

async function moveOver(from: string, to: string): Promise<void> {
  await rm(to, { force: true })
  await rename(from, to)
}

const mayWrite = (path: string) => accessSync(path, constants.W_OK)

/** The two change places, which only works on one disk. */
function onMac({ execPath, folder, replace }: Computer): Place | null {
  const app = resolve(execPath, '../../..')
  if (!app.endsWith('.app')) return null
  // Opened where it was downloaded, macOS runs a copy it cannot write to.
  mayWrite(app)
  mayWrite(dirname(app))
  if (!existsSync(replace) || statSync(app).dev !== statSync(folder).dev) return null
  const verify = async (staged: string): Promise<void> => {
    try {
      await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', staged])
    } catch (error) {
      // A number is its verdict; anything else, that it could not look.
      const { code } = error as { code?: unknown }
      throw typeof code === 'number' ? new Unusable('codesign', { cause: error }) : error
    }
  }
  return {
    name: 'staged',
    isFile: false,
    verify,
    // Not with Electron's `fs`, for which the `app.asar` in it is a folder.
    prepare: async (download, staged) => {
      const unpacked = `${staged}.partial`
      await run('/bin/rm', ['-rf', unpacked, staged])
      await run('/usr/bin/ditto', ['-x', '-k', download, unpacked])
      const { stdout } = await run('/bin/ls', [unpacked])
      const name = stdout.split('\n').find((one) => one.endsWith('.app'))
      if (!name) throw new Unusable('no app in the download')
      // Without `.app`: the system is not to offer it as a second one.
      await run('/bin/mv', [join(unpacked, name), staged])
      await run('/bin/rm', ['-rf', unpacked])
      await verify(staged)
      await run('/bin/rm', ['-f', download])
    },
    replacement: (staged, { version, up, outcome }) => ({
      command: replace,
      args: [String(process.pid), app, staged, version, up, outcome],
    }),
  }
}

/** Its own installer, which closes when it is done and opens the app again. */
function onWindows({ execPath }: Computer): Place | null {
  // Only what that installer put there.
  if (!existsSync(join(dirname(execPath), `Uninstall ${basename(execPath)}`))) return null
  mayWrite(dirname(execPath))
  return {
    name: 'staged.exe',
    isFile: true,
    prepare: moveOver,
    replacement: (staged) => ({ command: staged, args: ['--updated', '--force-run'] }),
  }
}

/** An AppImage is one file, wherever the user keeps it. A `.deb` belongs to the system. */
function onLinux({ appImage, args, folder, replace }: Computer): Place | null {
  if (!appImage) return null
  mayWrite(appImage)
  mayWrite(dirname(appImage))
  return {
    name: 'staged.AppImage',
    isFile: true,
    prepare: moveOver,
    replacement: (staged, { version, up, outcome }) => {
      const script = join(folder, 'replace.sh') // the AppImage's own files go when the app quits
      copyFileSync(replace, script)
      return {
        command: '/bin/sh',
        args: [script, String(process.pid), appImage, staged, version, up, outcome, ...args],
      }
    },
  }
}
