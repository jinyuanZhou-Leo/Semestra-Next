/**
 * Builds what `own-update.spec.ts` installs, into `out/installed` and `out/installed-next`: the
 * app as it is released, updating from the test's own releases, in this version and in a newer
 * one. It has a name of its own, to leave a Semestra on this computer alone.
 */
import { execFile } from 'node:child_process'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'

const here = join(import.meta.dirname, '..')
const run = promisify(execFile)
const target = {
  darwin: ['--mac', 'zip'],
  win32: ['--win', 'nsis'],
  linux: ['--linux', 'AppImage'],
}

await run(process.execPath, ['build.mjs', '--test'], { cwd: here })
const build = async (folder, ...more) => {
  await rm(join(here, folder), { recursive: true, force: true })
  const args = [
    ...['exec', 'electron-builder', ...target[process.platform], '--publish', 'never'],
    `-c.directories.output=${folder}`,
    '-c.appId=cc.jyleo.semestra.test',
    '-c.productName=Semestra Test',
    '-c.electronFuses.enableNodeCliInspectArguments=true',
    ...more,
  ]
  // `pnpm` is a script on Windows; none of this has a space but the name.
  const windows = process.platform === 'win32'
  const quoted = windows ? args.map((arg) => (arg.includes(' ') ? `"${arg}"` : arg)) : args
  await run('pnpm', quoted, { cwd: here, shell: windows, maxBuffer: 1 << 26 })
}
await Promise.all([
  build('out/installed'),
  build('out/installed-next', '-c.extraMetadata.version=999.0.0'),
])
