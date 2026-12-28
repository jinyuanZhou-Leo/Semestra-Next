import { execFileSync } from 'node:child_process'
import { cpSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { generateKeyPairSync } from 'node:crypto'
import { expect, test } from 'vitest'
import { newFolder } from '../src/main/fixtures.ts'
import { readManifest } from '../src/main/release.ts'
import { manifest, writeSigned } from './manifest.ts'

test('the app reads what a release writes', () => {
  const folder = newFolder()
  const names = ['app-2.0.0', 'runtime-win32-x64', 'local-ai-win32-x64']
  for (const name of names) writeFileSync(join(folder, `${name}.tar.zst`), name)
  writeFileSync(join(folder, 'Semestra-win-x64.exe'), 'installer')
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')

  const unchanged = manifest(folder, '2.0.0', 'same', { shell: '1.4.0', shellHash: 'same' })
  expect(unchanged.shell).toBe('1.4.0')
  const changed = manifest(folder, '2.0.0', 'other', { shell: '1.4.0', shellHash: 'same' })
  expect(changed.shell).toBe('2.0.0')

  writeSigned(folder, unchanged, privateKey.export({ type: 'pkcs8', format: 'pem' }).toString())
  const offer = readManifest(
    readFileSync(join(folder, 'desktop.json')),
    readFileSync(join(folder, 'desktop.json.sig'), 'utf8'),
    publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    'win32-x64',
  )
  expect(offer.shell).toBe('1.4.0')
  expect(offer.release?.app).toMatchObject({ file: 'app-2.0.0.tar.zst', bytes: 9 })
  expect(offer.release?.localAi?.file).toBe('local-ai-win32-x64.tar.zst')
  expect(offer.own).toMatchObject({ file: 'Semestra-win-x64.exe', bytes: 9 })
})

test('it is signed where no package is installed, only with the key the app trusts', () => {
  const root = newFolder()
  const repository = join(import.meta.dirname, '../../..')
  for (const file of [
    'apps/desktop/package.json',
    'apps/desktop/pack/manifest.ts',
    'packages/desktop-bridge/package.json',
    'packages/desktop-bridge/src/index.ts',
  ]) {
    cpSync(join(repository, file), join(root, file))
  }
  for (const name of ['app-2.0.0', 'runtime-linux-x64', 'local-ai-linux-x64']) {
    writeFileSync(join(root, `${name}.tar.zst`), name)
  }
  writeFileSync(join(root, 'Semestra-linux-x86_64.AppImage'), 'app')
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const sign = (key: typeof privateKey) =>
    execFileSync(
      process.execPath,
      [join(root, 'apps/desktop/pack/manifest.ts'), root, '2.0.0', 'hash'],
      {
        env: { DESKTOP_RELEASE_KEY: key.export({ type: 'pkcs8', format: 'pem' }).toString() },
        stdio: 'pipe',
      },
    )
  const trusted = publicKey.export({ type: 'spki', format: 'pem' }).toString()
  writeFileSync(join(root, 'apps/desktop/release-key.pub'), trusted)

  expect(() => sign(generateKeyPairSync('ed25519').privateKey)).toThrow(/not the key/)
  sign(privateKey)
  const signature = readFileSync(join(root, 'desktop.json.sig'), 'utf8')
  const offer = readManifest(
    readFileSync(join(root, 'desktop.json')),
    signature,
    trusted,
    'linux-x64',
  )
  expect(offer.shell).toBe('2.0.0')
})
