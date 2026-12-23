import { createServer, type RequestListener, type Server } from 'node:http'
import { afterEach, expect, test } from 'vitest'
import { forward, isOwnRequest, PAGE_POLICY } from './forward.ts'

let server: Server | undefined
afterEach(() => server?.close())

async function serve(listener: RequestListener): Promise<{ port: number; key: string }> {
  server = createServer(listener)
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
  return { port: (server.address() as { port: number }).port, key: 'secret' }
}

test('a request arrives whole and with the key, the answer comes back whole', async () => {
  const channel = await serve((request, response) => {
    let body = ''
    request.on('data', (chunk) => (body += chunk))
    request.on('end', () => {
      response.setHeader('set-cookie', ['a=1', 'b=2'])
      response.writeHead(201, { 'content-type': 'application/json' })
      const { method, url, headers } = request
      response.end(JSON.stringify({ method, url, body, key: headers['x-semestra-channel'] }))
    })
  })
  const request = new Request('http://semestra/files?q=%E8%AF%BE', { method: 'POST', body: '内容' })
  const answer = await forward(request, channel)
  expect(answer.status).toBe(201)
  expect(answer.headers.getSetCookie()).toEqual(['a=1', 'b=2'])
  expect(await answer.json()).toEqual({
    method: 'POST',
    url: '/files?q=%E8%AF%BE',
    body: '内容',
    key: 'secret',
  })
})

test('an event stream is passed on as it comes', async () => {
  const channel = await serve((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.write('data: 1\n\n') // and never ends
  })
  const stop = new AbortController()
  const answer = await forward(new Request('http://semestra/s', { signal: stop.signal }), channel)
  const { value } = await answer.body!.getReader().read()
  expect(Buffer.from(value!).toString()).toBe('data: 1\n\n')
  stop.abort()
})

test('answers without content, and pages with the policy', async () => {
  const channel = await serve((request, response) => {
    if (request.url === '/empty') return void response.writeHead(204).end()
    response.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': 'sandbox',
    })
    response.end('<p>')
  })
  const empty = await forward(new Request('http://semestra/empty'), channel)
  expect([empty.status, empty.body]).toEqual([204, null])
  const page = await forward(new Request('http://semestra/file'), channel)
  // Both apply: a file someone uploaded stays as restricted as the server made it.
  expect(page.headers.get('content-security-policy')).toBe(`sandbox, ${PAGE_POLICY}`)
})

test('only requests of its own page are taken', () => {
  const from = (headers: Record<string, string>) =>
    isOwnRequest({ headers: new Headers(headers), referrer: headers.referrer ?? '' } as Request)
  expect(from({})).toBe(true)
  expect(from({ origin: 'app://semestra' })).toBe(true)
  expect(from({ referrer: 'app://semestra/p/1' })).toBe(true)
  expect(from({ origin: 'https://example.com' })).toBe(false)
  expect(from({ origin: 'null' })).toBe(false)
  expect(from({ referrer: 'app://semestra.example.com/' })).toBe(false)
})
