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
  logPath: string
}

export type Failure = 'data_too_new' | 'upgrade_failed' | 'start_failed'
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
const LOG_BYTES = 5_000_000

export function pythonIn(runtime: string, platform = process.platform): string {
  return platform === 'win32' ? join(runtime, 'python.exe') : join(runtime, 'bin', 'python3')
}

/** This app's environment without what would change how the server or Python runs. */
export function serverEnv(env: NodeJS.ProcessEnv, layout: Layout): NodeJS.ProcessEnv {
  const kept = Object.entries(env).filter(
    ([name]) => !/^(PYTHON|SEMESTRA_|ELECTRON_|VIRTUAL_ENV$|CONDA_|LD_LIBRARY_PATH$|FORCE_COLOR$)/i.test(name),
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

export class Backend {
  #process: ChildProcess | null = null
  readonly channel: Channel
  /** Settles when the process has ended, however it did. */
  readonly ended: Promise<void>

  private constructor(process: ChildProcess, channel: Channel, ended: Promise<void>) {
    this.#process = process
    this.channel = channel
    this.ended = ended
    void ended.then(() => (this.#process = null))
  }

  /** Resolves once the server answers; rejects with `BackendFailed` when it does not start. */
  static async start(
    { layout, dataDir, backupDir, logPath }: Start,
    onStep: (step: Step) => void,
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
      child.once('exit', () => resolve())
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
    const port = await new Promise<number>((resolve, reject) => {
      let failure: Failure = 'start_failed'
      createInterface(child.stdout).on('line', (line) => {
        const said = JSON.parse(line) as { status?: Step; port?: number; failed?: Failure }
        if (said.status) onStep(said.status)
        if (said.failed) failure = said.failed
        if (said.port) resolve(said.port)
      })
      void ended.then(() => reject(new BackendFailed(failure)))
    })
    return new Backend(child, { port, key }, ended)
  }

  moveBackups(folder: string): void {
    this.#process?.stdin?.write(`${JSON.stringify({ backup_dir: folder })}\n`)
  }

  async stop(): Promise<void> {
    const child = this.#process
    if (!child) return
    child.stdin?.end()
    const timer = setTimeout(() => child.kill('SIGKILL'), STOP_MS)
    await this.ended
    clearTimeout(timer)
  }
}
