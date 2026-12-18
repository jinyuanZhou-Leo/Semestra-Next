/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_ORIGIN?: string
  readonly VITE_DOCS_URL?: string
  readonly VITE_EMAIL_DOMAINS?: string
  readonly VITE_SENTRY_DSN?: string
  /** 0 to 1; 0 turns performance tracing off. Default: 1 in development, 0.1 in production builds. */
  readonly VITE_SENTRY_TRACES_SAMPLE_RATE?: string
}

/** Injected by Vite (`define` in vite.config.ts and vitest.config.ts). */
declare const SEMESTRA_VERSION: string
declare const SENTRY_URL_WORDS: readonly string[]
declare const SEMESTRA_BUILD_TIME: string
