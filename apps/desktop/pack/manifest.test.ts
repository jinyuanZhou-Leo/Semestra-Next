import { readFileSync, writeFileSync } from 'node:fs'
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
})
