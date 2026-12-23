/**
 * Runs the app from this repository: `pnpm --filter @semestra/desktop dev`. The server is
 * `apps/api` with its own Python environment (`uv sync`), the page is built first. Its data is in
 * a folder of its own ("Semestra Dev"), apart from an installed app's.
 */
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import electron from 'electron'

const here = import.meta.dirname

function run(command, args, env = {}) {
  const { status } = spawnSync(command, args, {
    cwd: here,
    stdio: 'inherit',
    shell: process.platform === 'win32' && command === 'pnpm',
    env: { ...process.env, ...env },
  })
  if (status !== 0) process.exit(status ?? 1)
}

if (!process.argv.includes('--no-web')) {
  run('pnpm', ['--filter', '@semestra/web', 'build'], { VITE_API_ORIGIN: '' })
}
run(process.execPath, [resolve(here, 'build.mjs'), '--dev'])
run(electron, ['.'])
