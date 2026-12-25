import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { webFile } from './web-files.ts'

let root: string
let web: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'semestra-web-'))
  web = join(root, 'web')
  await mkdir(join(web, 'assets'), { recursive: true })
  await writeFile(join(web, 'index.html'), '<p>page</p>')
  await writeFile(join(web, 'assets', 'app 1.js'), 'code')
  await writeFile(join(root, 'secret.txt'), 'no')
})

afterEach(() => rm(root, { recursive: true }))

test('the page comes with its policy and is asked for again each time', async () => {
  const page = (await webFile(web, '/'))!
  expect(await page.text()).toBe('<p>page</p>')
  expect(page.headers.get('content-type')).toContain('text/html')
  expect(page.headers.get('content-security-policy')).toContain("default-src 'self'")
  expect(page.headers.get('cache-control')).toBe('no-cache')
})

test('its code never changes under the same name', async () => {
  const code = (await webFile(web, '/assets/app%201.js'))!
  expect(await code.text()).toBe('code')
  expect(code.headers.get('content-type')).toContain('text/javascript')
  expect(code.headers.get('cache-control')).toContain('immutable')
})

test.each(['/p/1/today', '/assets', '/index.html/more', '/..%2Fsecret.txt'])(
  '%s is not one of its files',
  async (pathname) => {
    expect(await webFile(web, pathname)).toBeNull()
  },
)
