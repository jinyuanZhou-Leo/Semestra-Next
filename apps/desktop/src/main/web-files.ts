import { readFile } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { withPolicy } from './forward.ts'

/**
 * What the build of the pages has. Named here rather than asked of the system: on Windows any
 * program may have changed what it says about `.js`, and a page takes no script of another type.
 */
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
}

/**
 * The file of a page at `pathname` in `folder`; null when there is none. Opening Semestra takes
 * some 240 of them, all small, so each is read whole: with `net.fetch` of a `file:` address for
 * each, it opened a seventh slower.
 */
export async function webFile(folder: string, pathname: string): Promise<Response | null> {
  const path = resolve(
    folder,
    `.${pathname === '/' ? '/index.html' : decodeURIComponent(pathname)}`,
  )
  if (!path.startsWith(folder + sep)) return null
  const content = await readFile(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR' || error.code === 'EISDIR') return null
    throw error
  })
  if (!content) return null
  const type = extname(path)
  const headers = new Headers({
    'content-type': TYPES[type] ?? 'application/octet-stream',
    'cache-control': pathname.startsWith('/assets/') ? 'max-age=31536000, immutable' : 'no-cache',
  })
  if (type === '.html') withPolicy(headers)
  return new Response(content, { headers })
}
