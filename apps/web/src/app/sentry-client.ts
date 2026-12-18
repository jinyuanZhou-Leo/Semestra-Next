// The Sentry SDK and its setup: loaded by `sentry.ts` only when a DSN is set. Named imports, so
// what is not used here (Session Replay, Feedback, profiling…) stays out of the chunk.
import {
  breadcrumbsIntegration,
  captureException,
  captureReactException,
  init,
  tanstackRouterBrowserTracingIntegration,
  type BrowserOptions,
} from '@sentry/react'
import type { AnyRouter } from '@tanstack/react-router'
import { isExpectedFailure } from './sentry-expected'
import { cleanBreadcrumb, cleanEvent, cleanSpan, tracesSampleRate } from './sentry-scrub'

type DataCollection = NonNullable<BrowserOptions['dataCollection']>

// Every category off: no user, cookies, headers, query strings, request or response bodies, local
// variables or source lines. `satisfies Required` makes a category a new SDK adds fail typecheck
// until it is listed here.
const COLLECT_NOTHING = {
  userInfo: false,
  cookies: false,
  httpHeaders: false,
  httpBodies: [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
  frameContextLines: 0,
} satisfies Required<DataCollection>

/** Reports an error the app caught (`componentStack` from an error boundary) or the browser raised (`mechanism`). */
export type Report = (error: unknown, how: { componentStack?: string; mechanism?: string }) => void

/** Starts the SDK; the router is what names transactions after route patterns. */
export function startSentry(dsn: string, router: AnyRouter): Report {
  const rate = tracesSampleRate(import.meta.env.VITE_SENTRY_TRACES_SAMPLE_RATE, import.meta.env.DEV)
  init({
    dsn,
    release: `semestra@${SEMESTRA_VERSION}`,
    environment: import.meta.env.DEV ? 'dev' : 'prod', // the API's names (`SEMESTRA_ENV`)
    dataCollection: COLLECT_NOTHING,
    // No sessions (release health) and no console output; clicks and typing never become
    // breadcrumbs. `cleanBreadcrumb` keeps navigation and requests, URLs cleaned.
    integrations: (defaults) => [
      ...defaults.filter(
        ({ name }) => !['Breadcrumbs', 'Console', 'BrowserSession'].includes(name),
      ),
      breadcrumbsIntegration({ dom: false }),
      ...(rate > 0
        ? [
            // The app is many small chunks: a span for each would be most of what is sent.
            tanstackRouterBrowserTracingIntegration(router, {
              ignoreResourceSpans: [
                'resource.script',
                'resource.css',
                'resource.link',
                'resource.other',
              ],
            }),
          ]
        : []),
    ],
    ...(rate > 0 && {
      tracesSampleRate: rate,
      // Trace headers only for an API on this page's origin. On another origin they would make every
      // read wait for a CORS preflight, which `app/api.ts` avoids; the server's traces then stand
      // on their own. Never a third party.
      tracePropagationTargets: import.meta.env.VITE_API_ORIGIN === '' ? [/^\/(?!\/)/] : [],
    }),
    beforeSend: (event, hint) =>
      isExpectedFailure(hint.originalException) ? null : cleanEvent(event),
    beforeBreadcrumb: cleanBreadcrumb,
    beforeSendSpan: cleanSpan,
  })
  return (error, { componentStack, mechanism }) => {
    if (componentStack !== undefined) {
      captureReactException(
        error,
        { componentStack },
        { mechanism: { handled: true, type: 'auto.function.react.error_boundary' } },
      )
    } else {
      captureException(error, { mechanism: { handled: false, type: mechanism ?? 'generic' } })
    }
  }
}
