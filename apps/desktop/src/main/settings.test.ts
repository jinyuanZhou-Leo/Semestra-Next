import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { SettingsFile } from './settings.ts'

const defaults = { on: false, access: 'computer', port: 16180 }

test.each([
  [
    { on: true, access: 'network', port: 16200 },
    { on: true, access: 'network', port: 16200 },
  ],
  [
    { on: true, access: 'everyone', port: 70_000 },
    { ...defaults, on: true },
  ],
  [{ on: 'yes', port: '16200' }, defaults],
  [null, defaults],
  ['on', defaults],
])('what the file says of the server is taken only where it makes sense: %j', (saved, read) => {
  const path = join(mkdtempSync(join(tmpdir(), 'settings-')), 'settings.json')
  writeFileSync(path, JSON.stringify({ keepRunning: false, connections: saved }))
  const { values } = new SettingsFile(path)
  expect(values.connections).toEqual(read)
  expect(values.keepRunning).toBe(false)
})
