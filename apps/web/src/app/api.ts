import { client } from '@semestra/api-client'
import type {
  InvalidateOptions,
  InvalidateQueryFilters,
  QueryClient,
  QueryKey,
} from '@tanstack/react-query'
import { atMost } from '@/lib/short-wait'
import { isReauthPending, isSignedIn, requestReauth } from './session-expiry'
import { randomId } from '@/lib/random-id'
import { requestAnswered, requestSent } from './own-requests'

client.setConfig({
  baseUrl: import.meta.env.VITE_API_ORIGIN ?? 'http://localhost:8000',
  credentials: 'include',
})

export class ApiError extends Error {
  constructor(
    readonly code: string,
    readonly params: Record<string, unknown>,
    readonly status: number,
  ) {
    super(code)
  }
}

/** Backend errors are `{ error: { code, params, request_id } }`; translate by `error_<code>`. */
export function toApiError(err: unknown, status = 0): ApiError {
  if (err instanceof ApiError) return err
  const body = (err as { error?: { code?: string; params?: Record<string, unknown> } } | undefined)
    ?.error
  return new ApiError(
    body?.code ?? (status === 0 ? 'network' : 'unknown'),
    body?.params ?? {},
    status,
  )
}

const CSRF_COOKIE = 'semestra_csrf'
const CSRF_HEADER = 'X-Semestra-CSRF'
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

function readCookie(name: string): string | undefined {
  for (const part of document.cookie.split('; ')) {
    const [key, ...value] = part.split('=')
    if (key === name) return decodeURIComponent(value.join('='))
  }
  return undefined
}

function withCsrf(request: Request): Request {
  const token = readCookie(CSRF_COOKIE)
  if (token && !SAFE_METHODS.has(request.method)) request.headers.set(CSRF_HEADER, token)
  return request
}

/** The CSRF header for requests made outside the generated client. */
function csrfHeaders(): Record<string, string> {
  const token = readCookie(CSRF_COOKIE)
  return token ? { [CSRF_HEADER]: token } : {}
}

// An unconsumed copy of every request, so a 401 can be retried after re-login.
const SESSION_LAPSED = new Set(['common.unauthenticated', 'auth.session_expired'])

const backups = new WeakMap<Request, Request>()

/**
 * Every request that changes data carries its own id (`X-Request-ID`): the events it causes carry
 * it back as `origin`, so the tab tells its own changes from anyone else's (`app/own-requests.ts`).
 * A read causes no events, and the header would make every cross-origin GET (the hosted app) wait
 * for a CORS preflight first, so reads go without it.
 */
client.interceptors.request.use((request) => {
  // A mutation that marks what its answer updated (`ownRequest`) names its id itself.
  const id =
    request.headers.get('X-Request-ID') ?? (SAFE_METHODS.has(request.method) ? null : randomId())
  if (id) {
    request.headers.set('X-Request-ID', id)
    requestSent(id)
  }
  backups.set(request, request.clone())
  return withCsrf(request)
})

type ErrorBody = { error?: { code?: string } } | null

/**
 * Whether this response means the session lapsed and the user signed in again, so the request
 * can be sent once more. Only a lapsed session asks for re-login: other 401s (e.g. a wrong current
 * password while changing it) are ordinary errors the page shows itself.
 */
async function reauthenticated(status: number, url: string, body: ErrorBody): Promise<boolean> {
  const isAuthRoute = new URL(url, window.location.href).pathname.startsWith('/auth/')
  if (status !== 401 || isAuthRoute || !(isSignedIn() || isReauthPending())) return false
  if (!SESSION_LAPSED.has(body?.error?.code ?? '')) return false
  return requestReauth()
}

/** The answer arrived (or the request failed): its events can now be told apart. */
function answered(request: Request | undefined) {
  const id = request?.headers.get('X-Request-ID')
  if (id) requestAnswered(id)
}

client.interceptors.error.use((error, _response, request) => {
  answered(request)
  return error
})

async function afterReauth(response: Response, request: Request): Promise<Response> {
  if (response.status !== 401) return response
  const body = (await response
    .clone()
    .json()
    .catch(() => null)) as ErrorBody
  const backup = backups.get(request)
  if (!backup || !(await reauthenticated(response.status, request.url, body))) return response
  return fetch(withCsrf(backup), { credentials: 'include' })
}

client.interceptors.response.use(async (response, request) => {
  // A request sent again after signing in is answered by its second response.
  const final = await afterReauth(response, request)
  answered(request)
  return final
})

/**
 * `fetch` with credentials for requests made outside the generated client (the assistant's
 * event streams): a non-GET request carries the CSRF header, and a request refused because the
 * session lapsed is sent once more after the user signs back in.
 */
export async function fetchWithReauth(url: string, init: RequestInit = {}): Promise<Response> {
  const send = () =>
    fetch(url, {
      ...init,
      credentials: 'include',
      // Read on each try: signing in again sets a new token.
      headers: { ...init.headers, ...(init.method && init.method !== 'GET' ? csrfHeaders() : {}) },
    })
  const first = await send()
  if (first.status !== 401) return first
  const body = (await first
    .clone()
    .json()
    .catch(() => null)) as ErrorBody
  return (await reauthenticated(first.status, url, body)) ? send() : first
}

client.interceptors.error.use((error, response) => toApiError(error, response?.status ?? 0))

/**
 * The generated operation a cached query reads (`'academicsTermList'`): hey-api puts it in the
 * key as `[{ _id, path, query }]`. Empty for a query of another kind.
 */
export function operationIdOf(queryKey: QueryKey): string {
  // oxlint-disable-next-line no-underscore-dangle -- hey-api's query key field
  const id = (queryKey[0] as { _id?: unknown } | undefined)?._id
  return typeof id === 'string' ? id : ''
}

/*
 * Refreshing after a write (M00 §4.7): a write is done once the server answered it, so what it
 * changed is refetched without anyone waiting for it. These helpers start the refetch and return
 * nothing; a mutation's `onSuccess`/`onSettled` must not return or await a refetch either
 * (TanStack Query waits for that promise before `mutate`'s callbacks run and `isPending` turns
 * false, so a dialog stayed open for a second round trip, and for good offline, where the refetch
 * pauses). `semestra/refresh-without-waiting` (scripts/oxlint-plugin.mjs) checks it. The one way
 * to wait for fresh data is `refreshed()`.
 */

/** Refetches every cached query of these generated operations (e.g. `['layoutsBoardGet']`). */
export function invalidateOperations(
  queryClient: QueryClient,
  operationIds: readonly string[],
): void {
  void queryClient.invalidateQueries({
    predicate: (query) => operationIds.includes(operationIdOf(query.queryKey)),
  })
}

/**
 * Refetches every cached query of the operations whose id starts with one of `prefixes`
 * (`['academics']`: everything a module reads), after a change made from this tab.
 */
export function invalidateOperationPrefixes(
  queryClient: QueryClient,
  prefixes: readonly string[],
  options?: InvalidateOptions,
): void {
  void queryClient.invalidateQueries(operationPrefixesFilter(prefixes), options)
}

/** The cached reads of the operations whose id starts with one of `prefixes`, as filters. */
export function operationPrefixesFilter(prefixes: readonly string[]): InvalidateQueryFilters {
  return {
    predicate: (query) => {
      const id = operationIdOf(query.queryKey)
      return id !== '' && prefixes.some((prefix) => id.startsWith(prefix))
    },
  }
}

/**
 * Refetches the queries `filters` match and waits for them, `SHORT_WAIT_MS` at most (offline the
 * refetch pauses: the caller goes on without it). Only for a caller that cannot go on before the
 * fresh data (a page about to open reads it and has nothing else to show), or a write whose
 * answer cannot reasonably be written into what shows it (a section's weekly times and the
 * calendars around them): a write that can say what changed writes its answer into the cache
 * instead. `joinRunning` waits for a refetch of them already on its way (one the caller just
 * started) instead of starting it again.
 */
export function refreshed(
  queryClient: QueryClient,
  filters: InvalidateQueryFilters,
  { joinRunning = false }: { joinRunning?: boolean } = {},
): Promise<void> {
  // oxlint-disable-next-line semestra/refresh-without-waiting -- the one bounded wait
  return atMost(queryClient.invalidateQueries(filters, { cancelRefetch: !joinRunning }))
}

/** The cached reads of these generated operations, as filters for `refreshed`. */
export function operationsFilter(operationIds: readonly string[]): InvalidateQueryFilters {
  return { predicate: (query) => operationIds.includes(operationIdOf(query.queryKey)) }
}

type ProgressOptions = {
  signal?: AbortSignal
  onProgress?: (loaded: number) => void
  /** Its id (`ownRequest`), for a caller that marks what the answer updated (`markUpToDate`). */
  requestId?: string
}

/**
 * A multipart POST with real byte progress, which `fetch` cannot report (file uploads). Stays
 * outside the generated client, so it adds the CSRF and request id headers itself and, like the
 * client, sends the upload again after a lapsed session is signed back in; errors are
 * `ApiError`s.
 */
export async function postWithProgress<T>(
  path: string,
  form: FormData,
  { requestId = randomId(), ...options }: ProgressOptions = {},
): Promise<T> {
  const url = `${client.getConfig().baseUrl ?? ''}${path}`
  requestSent(requestId)
  let done: { status: number; body: unknown }
  try {
    const first = await sendWithProgress(url, form, requestId, options)
    done = (await reauthenticated(first.status, url, first.body as ErrorBody))
      ? await sendWithProgress(url, form, requestId, options)
      : first
  } catch (error) {
    requestAnswered(requestId)
    throw error
  }
  requestAnswered(requestId)
  if (done.status >= 200 && done.status < 300) return done.body as T
  throw toApiError(done.body, done.status)
}

function sendWithProgress(
  url: string,
  form: FormData,
  requestId: string,
  { signal, onProgress }: ProgressOptions,
): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    request.open('POST', url)
    request.withCredentials = true
    request.setRequestHeader('X-Request-ID', requestId)
    for (const [name, value] of Object.entries(csrfHeaders())) request.setRequestHeader(name, value)
    if (onProgress) request.upload.onprogress = (event) => onProgress(event.loaded)
    request.onload = () => {
      let body: unknown = null
      try {
        body = JSON.parse(request.responseText)
      } catch {
        // not JSON: handled as an unknown error below
      }
      resolve({ status: request.status, body })
    }
    request.onerror = () => reject(toApiError(null))
    request.onabort = () => reject(new DOMException('Aborted', 'AbortError'))
    signal?.addEventListener('abort', () => request.abort(), { once: true })
    request.send(form)
  })
}
