// What may leave the browser in Sentry events, spans and breadcrumbs (see `sentry-client.ts`).
// Pure functions, so the rules are tested without the SDK.

/**
 * The path segments that are fixed words of the app or its API (`p`, `calendar-feed`) and a
 * route's `$param`s, listed at build time from the OpenAPI paths and the route tree
 * (`build/url-words.ts`). Anything else in a path is a value: an id, a slug, a folder or file name.
 */
const STATIC_SEGMENTS: ReadonlySet<string> = new Set(SENTRY_URL_WORDS)

/**
 * A URL without credentials, query string and fragment, and with every path segment that is not a
 * fixed word of the app (ids, codes, file names, anything the user typed) replaced by `:id`:
 * `https://api.example/programs/0192…/calendar-feed?token=x` → `https://api.example/programs/:id/calendar-feed`.
 */
export function cleanUrl(url: string): string {
  const [head = ''] = url.split(/[?#]/, 1)
  const origin = /^[a-z][a-z0-9+.-]*:\/\/[^/]*/i.exec(head)?.[0] ?? ''
  const path = head
    .slice(origin.length)
    .split('/')
    .map((segment) => (segment === '' || STATIC_SEGMENTS.has(segment) ? segment : ':id'))
    .join('/')
  return origin.replace(/\/\/[^/@]*@/, '//') + path
}

/** `/_authed/p/$programId/c/$courseId/$page` → `/p/$programId/c/$courseId/$page`: the URL pattern of a route id. */
export function routePattern(routeId: string): string {
  return routeId
    .split('/')
    .filter((segment) => !segment.startsWith('_'))
    .map((segment) => segment.replace(/_$/, ''))
    .join('/')
}

const URL_KEYS = new Set([
  'url.full',
  'url.path',
  'http.url',
  'http.target',
  'sentry.http.prefetch',
])
// The query string and fragment of a URL, the route's parameters (ids), and descriptions of DOM
// elements: `htmlTreeAsString` writes `aria-label`, `title`, `alt` and `name` values into them.
const DROPPED_KEYS =
  /^(?:url\.query|url\.fragment|http\.query|http\.fragment|url\.path\.parameter\..+|params\..+|.*\.(?:element|target|selector)|.*\.source\.\d+|cls\.source\.\d+)$/

/** Span (or trace context) attributes with URLs cleaned and the keys above removed. */
export function cleanAttributes<T extends Record<string, unknown> | undefined>(attributes: T): T {
  if (!attributes) return attributes
  const out: Record<string, unknown> = {}
  for (const [key, raw] of Object.entries(attributes)) {
    if (DROPPED_KEYS.test(key)) continue
    // Typed attributes are `{ value, type }`.
    const value = isTyped(raw) ? raw.value : raw
    const clean =
      typeof value === 'string' && (URL_KEYS.has(key) || /^https?:\/\//.test(value))
        ? cleanUrl(value)
        : value
    out[key] = isTyped(raw) ? { ...raw, value: clean } : clean
  }
  return out as T
}

const isTyped = (value: unknown): value is { value: unknown } =>
  typeof value === 'object' && value !== null && 'value' in value

/** A span name: a route id becomes its URL pattern, a name with a URL in it loses its ids. */
export function cleanSpanName(name: string, attributes: Record<string, unknown> | undefined) {
  const template = attributes?.['url.template']
  if (typeof template === 'string' && name === template) return routePattern(template)
  return name.replace(/(?:https?:\/\/|\/)\S*/g, (url) => cleanUrl(url))
}

type SpanLike = { name: string; attributes: Record<string, unknown> }

/** `beforeSendSpan`: route patterns for names and `url.template`, clean URLs, no element selectors. */
export function cleanSpan<T extends SpanLike>(span: T): T {
  const attributes = cleanAttributes(span.attributes)
  const template = attributes['url.template']
  const pattern = typeof template === 'string' ? routePattern(template) : undefined
  return {
    ...span,
    name: cleanSpanName(span.name, span.attributes),
    attributes: pattern === undefined ? attributes : { ...attributes, 'url.template': pattern },
  }
}

type EventLike = {
  user?: unknown
  transaction?: string
  request?: { url?: string }
  breadcrumbs?: BreadcrumbLike[]
  contexts?: { trace?: { data?: Record<string, unknown> } }
}

/** `beforeSend` for errors: no user, the page URL without query string and ids, clean trace data. */
export function cleanEvent<T extends EventLike>(event: T): T {
  delete event.user
  if (event.request) event.request = { url: event.request.url && cleanUrl(event.request.url) }
  // A route id, or (when no route matched) the page's own path, which the browser SDK uses as the name.
  if (event.transaction?.startsWith('/')) {
    event.transaction = cleanUrl(routePattern(event.transaction))
  }
  if (event.contexts?.trace?.data) {
    event.contexts.trace.data = cleanAttributes(event.contexts.trace.data)
  }
  if (event.breadcrumbs) {
    event.breadcrumbs = event.breadcrumbs.flatMap((crumb) => cleanBreadcrumb(crumb) ?? [])
  }
  return event
}

type BreadcrumbLike = { category?: string; data?: Record<string, unknown> }

/**
 * `beforeBreadcrumb`: only navigation and requests are kept, with clean URLs. What the user
 * clicked, typed or logged (`ui.*`, `console`) could hold their text, so it never leaves.
 */
export function cleanBreadcrumb<T extends BreadcrumbLike>(crumb: T): T | null {
  if (!crumb.category || !['navigation', 'fetch', 'xhr'].includes(crumb.category)) return null
  if (!crumb.data) return crumb
  const data = { ...crumb.data }
  for (const key of ['url', 'from', 'to']) {
    if (typeof data[key] === 'string') data[key] = cleanUrl(data[key])
  }
  return { ...crumb, data }
}

/**
 * The share of traces sent, from `VITE_SENTRY_TRACES_SAMPLE_RATE` (0 to 1): none unless it is set,
 * because tracing spends the project's span quota.
 */
export function tracesSampleRate(configured: string | undefined): number {
  const rate = configured?.trim() ? Number(configured) : Number.NaN
  return rate >= 0 && rate <= 1 ? rate : 0
}
