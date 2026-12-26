import { spawn, type ChildProcess, type ChildProcessByStdio } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { closeSync, mkdirSync, openSync, renameSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import type { Readable, Writable } from 'node:stream'

/**
 * The server of Semestra as a child process (M19 §3). The two talk over pipes, a JSON object a
 * line (`apps/api/src/semestra/desktop.py`): the key of this start goes in, what it is doing and
 * then its port come out. Closing its stdin stops it, which also happens when this app dies.
 */

export interface Layout {
  /** The unpacked Python. */
  runtime: string
  /** The server's code: `src/` and `migrations/`. */
  api: string
  /** The built web app. */
  web: string
  /** The unpacked local AI libraries, when they are to be used. */
  localAi: string | null
}

export interface Start {
  layout: Layout
  dataDir: string
  backupDir: string
  connections: Connections
  logPath: string
}

/** From where other programs may connect, and at which port; null: they may not. */
export type Connections = { access: 'computer' | 'network'; port: number } | null
export type ConnectionsAnswer = 'on' | 'off' | 'port_in_use'

export type Failure = 'data_too_new' | 'upgrade_failed' | 'disk_full' | 'in_use' | 'start_failed'
export type Step = 'starting' | 'preparing' | 'backing_up' | 'upgrading'

export class BackendFailed extends Error {
  readonly failure: Failure

  constructor(failure: Failure) {
    super(failure)
    this.failure = failure
  }
}

export interface Channel {
  port: number
  key: string
}

/** Longer than the server gives itself (`desktop.py`, GIVE_UP_SECONDS). */
const STOP_MS = 14_000
/** A first start behind a virus scanner takes a minute; an upgrade of much data, a few. */
const STALL_MS = 15 * 60_000
const LOG_BYTES = 5_000_000

export function pythonIn(runtime: string, platform = process.platform): string {
  return platform === 'win32' ? join(runtime, 'python.exe') : join(runtime, 'bin', 'python3')
}

/** This app's environment without what would change how the server or Python runs. */
export function serverEnv(env: NodeJS.ProcessEnv, layout: Layout): NodeJS.ProcessEnv {
  const kept = Object.entries(env).filter(
    ([name]) =>
      !/^(PYTHON|SEMESTRA_|ELECTRON_|VIRTUAL_ENV$|CONDA_|LD_LIBRARY_PATH$|FORCE_COLOR$)/i.test(
        name,
      ),
  )
  const path = [join(layout.api, 'src'), ...(layout.localAi ? [layout.localAi] : [])]
  return {
    ...Object.fromEntries(kept),
    PYTHONPATH: path.join(process.platform === 'win32' ? ';' : ':'),
    // Windows still reads and writes text files in the system's own encoding otherwise.
    PYTHONUTF8: '1',
    PYTHONNOUSERSITE: '1',
    PYTHONDONTWRITEBYTECODE: '1',
    PYTHONUNBUFFERED: '1',
    // What it prints goes to a file; made to use colors, it does not even start on Windows.
    NO_COLOR: '1',
  }
}

/** The log of the server; the previous one is kept when it gets long. */
function openLog(path: string): number {
  mkdirSync(dirname(path), { recursive: true })
  try {
    if (statSync(path).size > LOG_BYTES) renameSync(path, `${path}.1`)
  } catch {
    // The first start.
  }
  return openSync(path, 'a')
}

export interface Listener {
  onStep(step: Step): void
  /** After each backup, whether it worked. */
  onBackup(worked: boolean): void
  /** Each time what other programs may do was applied. */
  onConnections(answer: ConnectionsAnswer): void
}

export class Backend {
  readonly #process: ChildProcess
  readonly channel: Channel
  /** Settles when the process has ended, however it did. */
  readonly ended: Promise<void>
  /** Those waiting for their answer, which come in order. */
  readonly #asked: (() => void)[]

  private constructor(
    process: ChildProcess,
    channel: Channel,
    ended: Promise<void>,
    asked: (() => void)[],
  ) {
    this.#process = process
    this.channel = channel
    this.ended = ended
    this.#asked = asked
  }

  /**
   * Resolves once the server answers. Rejects when it does not start (`BackendFailed`), says
   * nothing for `stallMs`, or `signal` calls it off; the process is gone by then.
   */
  static async start(
    { layout, dataDir, backupDir, connections, logPath }: Start,
    { onStep, onBackup, onConnections }: Listener,
    signal?: AbortSignal,
    stallMs = STALL_MS,
  ): Promise<Backend> {
    const key = randomBytes(32).toString('hex')
    const log = openLog(logPath)
    const child = spawn(pythonIn(layout.runtime), ['-P', '-m', 'semestra.cli', 'desktop'], {
      cwd: layout.api,
      env: serverEnv(process.env, layout),
      stdio: ['pipe', 'pipe', log],
      windowsHide: true,
    }) as ChildProcessByStdio<Writable, Readable, null>
    closeSync(log)
    const ended = new Promise<void>((resolve) => {
      child.once('close', () => resolve())
      child.once('error', () => resolve()) // it could not be started at all
    })
    child.stdin.on('error', () => undefined) // it is gone; `ended` says so
    child.stdin.write(
      `${JSON.stringify({
        key,
        data_dir: dataDir,
        web_dir: layout.web,
        backup_dir: backupDir,
        local_ai: layout.localAi !== null,
      })}\n`,
    )
    // A line of its own, which a version from before it passes over.
    if (connections) child.stdin.write(`${JSON.stringify({ connections })}\n`)
    const asked: (() => void)[] = []
    let failure: Failure = 'start_failed'
    const port = Promise.withResolvers<number | null>()
    const giveUp = () => child.kill('SIGKILL')
    const stalled = setTimeout(giveUp, stallMs)
    createInterface(child.stdout).on('line', (line) => {
      const said = JSON.parse(line) as {
        status?: Step
        port?: number
        failed?: Failure
        backup?: 'done' | 'failed'
        connections?: ConnectionsAnswer
      }
      stalled.refresh()
      if (said.status) onStep(said.status)
      if (said.failed) failure = said.failed
      if (said.port) port.resolve(said.port)
      if (said.backup) onBackup(said.backup === 'done')
      if (said.connections) {
        onConnections(said.connections)
        asked.shift()?.()
      }
    })
    void ended.then(() => port.resolve(null))
    const callOff = () => void end(child, ended)
    signal?.addEventListener('abort', callOff)
    if (signal?.aborted) callOff()
    const at = await port.promise
    clearTimeout(stalled)
    signal?.removeEventListener('abort', callOff)
    if (signal?.aborted) {
      await end(child, ended)
      throw signal.reason
    }
    if (at === null) throw new BackendFailed(failure)
    return new Backend(child, { port: at, key }, ended, asked)
  }

  moveBackups(folder: string): void {
    this.#process.stdin?.write(`${JSON.stringify({ backup_dir: folder })}\n`)
  }

  /** Resolves once it applies (`onConnections` says how that went), or the server is gone. */
  async setConnections(connections: Connections): Promise<void> {
    const applied = new Promise<void>((resolve) => this.#asked.push(resolve))
    this.#process.stdin?.write(`${JSON.stringify({ connections })}\n`)
    await Promise.race([applied, this.ended])
  }

  stop(): Promise<void> {
    return end(this.#process, this.ended)
  }
}

/** Asks the process to end, and sees to it. */
async function end(child: ChildProcess, ended: Promise<void>): Promise<void> {
  child.stdin?.end()
  const timer = setTimeout(() => child.kill('SIGKILL'), STOP_MS)
  await ended
  clearTimeout(timer)
}
