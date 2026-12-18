import { readFileSync } from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')

/**
 * The fixed words of the app's addresses: the literal segments of the API's paths (OpenAPI) and of
 * the pages' routes. Error reports keep these in the URLs they send; every other segment (an id, a
 * code, a name, a file name) is replaced (`app/sentry-scrub.ts`, `SENTRY_URL_WORDS`), and so is a route's `$parameter`.
 */
export function urlWords(): string[] {
  const openapi = JSON.parse(
    readFileSync(path.join(root, '../../packages/api-client/openapi.json'), 'utf8'),
  ) as { paths: Record<string, unknown> }
  const routes = readFileSync(path.join(root, 'src/routeTree.gen.ts'), 'utf8')
  const words = new Set<string>()
  // An API path's `{parameter}` is a value, never a word.
  for (const route of Object.keys(openapi.paths)) {
    for (const segment of route.split('/'))
      if (segment && !segment.includes('{')) words.add(segment)
  }
  // A page route's `$parameter` stays as written: it is a pattern, not what the user's address held.
  for (const [, route] of routes.matchAll(/fullPath: '([^']*)'/g)) {
    for (const segment of route!.split('/')) if (segment) words.add(segment)
  }
  return [...words].sort()
}
