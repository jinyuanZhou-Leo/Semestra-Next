import { request as httpRequest } from 'node:http'
import { Readable } from 'node:stream'
import type { Channel } from './backend.ts'

/**
 * Hands the window's requests to the server (M19 §3). The page only knows `app://semestra`; the
 * port and the key stay in this process.
 */

export const ORIGIN = 'app://semestra'

/** The page may load only what Semestra serves, and pictures from the web (Canvas pages). */
export const PAGE_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "frame-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join('; ')

/** Between two hops only: they say nothing about the message itself. */
const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'host'])

/**
 * Whether the request comes from Semestra's own page. No other page can be opened in the app's
 * windows (`windows.ts`), and a request says where it comes from in `Origin` or its referrer, so
 * this holds even if one were.
 */
export function isOwnRequest(request: Request): boolean {
  const from = request.headers.get('origin') ?? request.referrer
  return !from || from === 'about:client' || from === ORIGIN || from.startsWith(`${ORIGIN}/`)
}

export function forward(request: Request, { port, key }: Channel): Promise<Response> {
  const { pathname, search } = new URL(request.url)
  const headers: Record<string, string> = {}
  for (const [name, value] of request.headers) if (!HOP_BY_HOP.has(name)) headers[name] = value
  headers['x-semestra-channel'] = key
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(
      { host: '127.0.0.1', port, method: request.method, path: pathname + search, headers },
      (answer) => {
        const received = new Headers()
        for (let i = 0; i < answer.rawHeaders.length; i += 2) {
          const name = answer.rawHeaders[i]!
          if (!HOP_BY_HOP.has(name.toLowerCase())) received.append(name, answer.rawHeaders[i + 1]!)
        }
        if (received.get('content-type')?.startsWith('text/html')) withPolicy(received)
        const status = answer.statusCode ?? 502
        const empty = status === 204 || status === 304 || request.method === 'HEAD'
        if (empty) answer.resume()
        const body = empty ? null : (Readable.toWeb(answer) as unknown as ReadableStream)
        resolve(new Response(body, { status, headers: received }))
      },
    )
    outgoing.on('error', reject)
    request.signal.addEventListener('abort', () => outgoing.destroy())
    if (request.body) {
      const body = Readable.fromWeb(request.body as Parameters<typeof Readable.fromWeb>[0])
      body.on('error', () => outgoing.destroy())
      body.pipe(outgoing)
    } else outgoing.end()
  })
}

/** Adds the page's policy, beside a stricter one the server may have set (a file it serves). */
export function withPolicy(headers: Headers): void {
  headers.append('content-security-policy', PAGE_POLICY)
}
