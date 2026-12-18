import { sentryVitePlugin } from '@sentry/bundler-plugins/vite'
import type { Plugin } from 'vite'

type Env = Record<string, string | undefined>

/** Whether a build has everything to upload source maps (a build environment variable, not Vite's .env files). */
export const uploadsSourceMaps = (env: Env) =>
  Boolean(env.SENTRY_AUTH_TOKEN && env.SENTRY_ORG && env.SENTRY_PROJECT)

// Source maps for Sentry, only when a build has everything to upload them. The plugin turns on
// hidden maps, uploads them by debug id and keeps them out of dist (`delete`). Same release name as
// the SDK's (`app/sentry-client.ts`), so the release is not injected into the chunks (that renames
// the entry on every release). A Sentry that cannot be reached warns instead of failing the build.
export function sentrySourceMaps(env: Env, version: string): Plugin[] {
  if (!uploadsSourceMaps(env)) return []
  // `telemetry: false` only covers the plugin itself. The `sentry` CLI it runs has its own
  // telemetry, to Sentry's own servers even when `SENTRY_URL` is a self-hosted one, and only this
  // variable turns it off.
  process.env.SENTRY_CLI_NO_TELEMETRY = '1'
  return sentryVitePlugin({
    authToken: env.SENTRY_AUTH_TOKEN,
    org: env.SENTRY_ORG,
    project: env.SENTRY_PROJECT,
    ...(env.SENTRY_URL && { url: env.SENTRY_URL }),
    telemetry: false,
    release: { name: `semestra@${version}`, inject: false, setCommits: false, deploy: false },
    sourcemaps: { delete: true },
    errorHandler: (error) =>
      console.warn(`Source maps were not uploaded to Sentry: ${error.message}`),
  }) as Plugin[]
}

// What the plugin adds to every chunk: a script that records the chunk's debug id, which does not
// compress (about 160 bytes a chunk, and the sign-in page has 50 or so of them).
const DEBUG_ID_SNIPPET =
  /\(function\(\)\{try\{var \w+=typeof globalThis[^]*?_sentryDebugIdIdentifier=`sentry-dbid-[0-9a-f-]{36}`\)\}catch(?:\(\w+\))?\{\}\}\)\(\);?/g

/** A chunk's code without the debug id script, so the sign-in budget measures our own code. */
export const withoutDebugIds = (code: string) => code.replace(DEBUG_ID_SNIPPET, '')
