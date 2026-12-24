/**
 * Makes an installer for this computer from the code as it is here, to try and debug the app as
 * people get it: `pnpm desktop:pack [--dir]` (M19 §7). `--dir` leaves the app in a folder.
 *
 * It is "Semestra Dev", with the data of `pnpm desktop:dev`, beside an installed Semestra. The
 * release it unpacks on its first start is inside it, signed with a key made here and thrown
 * away; released apps trust neither.
 */
import { spawnSync } from 'node:child_process'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join, relative } from 'node:path'
import { manifest, writeSigned } from './manifest.ts'

const desktop = join(import.meta.dirname, '..')
const root = join(desktop, '../..')
const out = join(desktop, 'out/dev')
const target = `${process.platform}-${process.arch}`

if (!['darwin-arm64', 'win32-x64', 'linux-x64'].includes(target)) {
  throw new Error(`The desktop app does not exist for ${target}`)
}

function run(command: string, args: string[], env: Record<string, string> = {}): void {
  const { status, error } = spawnSync(command, args, {
    cwd: desktop,
    stdio: 'inherit',
    shell: process.platform === 'win32' && command === 'pnpm', // a .cmd there
    env: { ...process.env, ...env },
  })
  if (error) throw error
  if (status !== 0) process.exit(status ?? 1)
}

const { version } = JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8')) as {
  version: string
}
// Laid out like the published ones (`feed.ts`).
const packs = join(out, `release/download/v${version}`)
const latest = join(out, 'release/latest/download')
rmSync(out, { recursive: true, force: true })
mkdirSync(latest, { recursive: true })

run('pnpm', ['--filter', '@semestra/web', 'build'], { VITE_API_ORIGIN: '' })
const packer = ['run', '--project', join(root, 'apps/api'), 'python', 'pack/packs.py', '--quick']
run('uv', [...packer, packs, 'app', target], { PYTHONWARNINGS: 'ignore::SyntaxWarning' })

const key = generateKeyPairSync('ed25519')
writeSigned(
  latest,
  manifest(packs, version, 'dev', null),
  key.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
)
const build = createHash('sha256').update(readFileSync(join(latest, 'desktop.json')))
run(process.execPath, ['build.mjs', '--packed'], {
  PACKED_BUILD: build.digest('hex'),
  PACKED_KEY: key.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
})
const options = ['--config', 'electron-builder.dev.yml', '--publish', 'never']
run('pnpm', ['exec', 'electron-builder', ...options, ...process.argv.slice(2)])
console.log(`Semestra Dev is in ${relative(process.env.INIT_CWD ?? root, out)}`)
