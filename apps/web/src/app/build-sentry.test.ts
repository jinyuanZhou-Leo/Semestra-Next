import { afterEach, describe, expect, it } from 'vitest'
import { sentrySourceMaps, withoutDebugIds } from '../../build/sentry-source-maps'

// What Sentry's build plugin writes at the top of every chunk (see `build/sentry-source-maps.ts`).
const SNIPPET =
  '(function(){try{var e=typeof globalThis<`u`?globalThis:typeof window<`u`?window:typeof global<`u`?global:typeof self<`u`?self:{},t=new e.Error().stack;t&&(e._sentryDebugIds=e._sentryDebugIds||{},e._sentryDebugIds[t]=`2a29f595-5795-4b51-8464-342ae81db7eb`,e._sentryDebugIdIdentifier=`sentry-dbid-2a29f595-5795-4b51-8464-342ae81db7eb`)}catch{}})();'
const CODE = 'var a=1;export{a as default};'

describe('the sign-in budget', () => {
  it('counts a chunk the same with and without the debug id script', () => {
    expect(withoutDebugIds(SNIPPET + CODE)).toBe(CODE)
    expect(withoutDebugIds(SNIPPET.replace('catch{}', 'catch(e){}') + CODE)).toBe(CODE)
    expect(withoutDebugIds(CODE)).toBe(CODE)
  })
})

describe('source maps for Sentry', () => {
  afterEach(() => {
    delete process.env.SENTRY_CLI_NO_TELEMETRY
  })

  const upload = { SENTRY_AUTH_TOKEN: 'token', SENTRY_ORG: 'org', SENTRY_PROJECT: 'project' }

  it('keeps the sentry CLI from reporting to Sentry itself (`telemetry: false` does not reach it)', () => {
    expect(sentrySourceMaps(upload, '1.0.0').length).toBeGreaterThan(0)
    expect(process.env.SENTRY_CLI_NO_TELEMETRY).toBe('1')
  })

  it('does nothing unless the build has the token, organization and project', () => {
    expect(sentrySourceMaps({ ...upload, SENTRY_PROJECT: undefined }, '1.0.0')).toEqual([])
    expect(process.env.SENTRY_CLI_NO_TELEMETRY).toBeUndefined()
  })
})
