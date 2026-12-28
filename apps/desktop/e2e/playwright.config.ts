import { defineConfig } from '@playwright/test'

/**
 * The app as it is installed, from its first download to a failed update (M19 §7). Needs the packs
 * of this computer (`pack/packs.py --quick out/packs <target>`) and `node build.mjs --test`.
 * `SEMESTRA_E2E_APP` is the packaged program; without it Electron runs `dist/` as it is.
 * With `SEMESTRA_E2E_INSTALLED` it is `own-update.spec.ts` instead, for what `installed.mjs` built.
 */
export default defineConfig({
  testDir: '.',
  testMatch: process.env.SEMESTRA_E2E_INSTALLED ? 'own-update.spec.ts' : 'desktop.spec.ts',
  outputDir: '../out/e2e-results',
  workers: 1,
  timeout: 900_000,
  expect: { timeout: 20_000 },
  reporter: 'list',
})
