import type { AnyRouter } from '@tanstack/react-router'
import type { Report } from './sentry-client'

const DSN = import.meta.env.VITE_SENTRY_DSN
const EARLY_LIMIT = 20

type Early = Parameters<Report>
let report: Report | undefined
const early: Early[] = []

let startLoading: (() => void) | undefined

function hold(...args: Early) {
  if (report) report(...args)
  else if (early.length < EARLY_LIMIT) early.push(args)
  // An app that fails before its first page renders never gets to the usual moment, which is
  // exactly when a report matters: the first early error starts the download.
  startLoading?.()
}

const onError = (event: ErrorEvent) => hold(event.error ?? event.message, { mechanism: 'onerror' })
const onRejection = (event: PromiseRejectionEvent) =>
  hold(event.reason, { mechanism: 'onunhandledrejection' })

/**
 * Optional error and performance tracking. Without `VITE_SENTRY_DSN` the SDK is never even
 * downloaded and none of this is in the build. Errors raised until the SDK has downloaded and
 * started wait here (a few of them) and are reported then.
 */
export function initSentry(router: AnyRouter): void {
  if (!DSN) return
  addEventListener('error', onError)
  addEventListener('unhandledrejection', onRejection)
  // The SDK (about 57 kB gzip) downloads after the first page has rendered, not with the requests
  // and scripts the page needs to get there.
  let requested = false
  startLoading = () => {
    if (requested) return
    requested = true
    stopWaiting()
    load(DSN, router)
  }
  const stopWaiting = router.subscribe('onRendered', startLoading)
}

function load(dsn: string, router: AnyRouter) {
  import('./sentry-client').then(
    ({ startSentry }) => {
      const start = startSentry(dsn, router)
      // From here the SDK's own handlers catch these, so ours go (in the same step: nothing is
      // caught twice or missed).
      removeEventListener('error', onError)
      removeEventListener('unhandledrejection', onRejection)
      report = start
      for (const args of early.splice(0)) start(...args)
    },
    // Blocked or offline: the app works the same without it.
    () => {
      removeEventListener('error', onError)
      removeEventListener('unhandledrejection', onRejection)
      early.length = 0
    },
  )
}

/** React's `onCaughtError` (error boundaries, the router's included): the default console output, and a report. */
export const onCaughtError = DSN
  ? (error: unknown, { componentStack }: { componentStack?: string }) => {
      console.error(error, componentStack)
      hold(error, { componentStack: componentStack ?? '' })
    }
  : undefined
