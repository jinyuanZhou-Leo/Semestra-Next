/** Prints what tells one version of the app itself from another; `node build.mjs` comes first. */
import { createHash } from 'node:crypto'
import { globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const here = join(import.meta.dirname, '..')

const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')

/** Changes when the installers have to be downloaded again: this package's code, or Electron. */
function shellHash(): string {
  const { electron, 'electron-builder': builder } = JSON.parse(
    readFileSync(join(here, 'package.json'), 'utf8'),
  ).devDependencies as Record<string, string>
  const files = globSync(['dist/**/*.*', 'src/replace/*', 'assets/*', 'electron-builder.yml'], {
    cwd: here,
  })
    .filter((file) => !file.endsWith('.map'))
    .toSorted()
    .map((file) => `${file.replaceAll('\\', '/')} ${sha256(readFileSync(join(here, file)))}`)
  return sha256([`electron ${electron}`, `builder ${builder}`, ...files].join('\n'))
}

console.log(shellHash())
