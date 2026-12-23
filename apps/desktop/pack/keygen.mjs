/**
 * Makes the key that signs releases of the desktop app (M19 §5). Once, by the owner:
 *
 *     node apps/desktop/pack/keygen.mjs
 *     gh secret set DESKTOP_RELEASE_KEY < apps/desktop/release-key.pem
 *
 * Commit `release-key.pub`. Keep `release-key.pem` somewhere safe and never commit it: whoever has
 * it can ship code to every installed app, and without it no installed app can update again.
 */
import { generateKeyPairSync } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

const folder = join(import.meta.dirname, '..')
const { publicKey, privateKey } = generateKeyPairSync('ed25519')
// `wx`: a key that exists is never replaced.
writeFileSync(
  join(folder, 'release-key.pem'),
  privateKey.export({ type: 'pkcs8', format: 'pem' }),
  { flag: 'wx', mode: 0o600 },
)
writeFileSync(join(folder, 'release-key.pub'), publicKey.export({ type: 'spki', format: 'pem' }), {
  flag: 'wx',
})
console.log('Wrote release-key.pem (secret) and release-key.pub (commit it).')
