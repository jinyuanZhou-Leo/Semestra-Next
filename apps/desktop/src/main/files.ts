import { readFileSync, renameSync, writeFileSync } from 'node:fs'

/** The JSON in a file, or null when it is missing or not JSON. */
export function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

/** Replaces the file whole: the app may be killed at any moment. */
export function writeJson(path: string, value: unknown): void {
  writeFileSync(`${path}.partial`, JSON.stringify(value, null, 2))
  renameSync(`${path}.partial`, path)
}
