import path from 'node:path'
import { paraglideVitePlugin } from '@inlang/paraglide-js'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'
import { urlWords } from './build/url-words'

export default defineConfig({
  define: {
    SENTRY_URL_WORDS: JSON.stringify(urlWords()),
    SEMESTRA_VERSION: JSON.stringify('0.0.0-test'),
    SEMESTRA_BUILD_TIME: JSON.stringify('2026-01-01T00:00:00.000Z'),
  },
  resolve: { alias: { '@': path.resolve(import.meta.dirname, 'src') } },
  plugins: [
    // Compiled as in the build (`vite.config.ts`), so tests see the same caching: a test can check
    // that an action doesn't redraw something (schedule.test.tsx, the calendar's details).
    react({ compiler: { eslintSuppressionRules: [] } }),
    paraglideVitePlugin({
      project: './project.inlang',
      outdir: './src/paraglide',
      emitTsDeclarations: true,
      // localStorage first so tests can switch the language; empty storage means English.
      strategy: ['localStorage', 'baseLocale'],
    }),
  ],
  test: {
    globals: false,
    // `.test.ts` files test plain logic and run in Node; `.test.tsx` files render and get jsdom,
    // whose setup costs about as much as a small file's tests.
    projects: [
      { extends: true, test: { name: 'unit', include: ['src/**/*.test.ts'], environment: 'node' } },
      {
        extends: true,
        test: {
          name: 'dom',
          include: ['src/**/*.test.tsx'],
          environment: 'jsdom',
          setupFiles: ['./src/test-setup.ts'],
          // Room for a few of the waits above (src/test-setup.ts).
          testTimeout: 20_000,
        },
      },
    ],
  },
})
