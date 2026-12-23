import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { Backend, pythonIn, serverEnv, type Start } from './backend.ts'
import { newFolder } from './fixtures.ts'

/** A "Python" that is this Node running `script`, on the same pipes as the real server. */
function start(script: string): Start {
  const root = newFolder()
  const layout = {
    runtime: join(root, 'runtime'),
    api: root,
    web: join(root, 'web'),
    localAi: null,
  }
  const python = pythonIn(layout.runtime)
  mkdirSync(dirname(python), { recursive: true })
  writeFileSync(join(root, 'server.cjs'), `${PRELUDE}\n${script}`)
  writeFileSync(python, `#!/bin/sh\nexec '${process.execPath}' '${join(root, 'server.cjs')}'\n`)
  chmodSync(python, 0o755)
  return { layout, dataDir: join(root, 'data'), backupDir: 'b', logPath: join(root, 'logs/s.log') }
}

const PRELUDE = `
const say = (message) => process.stdout.write(JSON.stringify(message) + '\\n')
const lines = require('node:readline').createInterface({ input: process.stdin })
`

// The stand-in is a shell script; the real server runs on Windows in `e2e/`.
describe.skipIf(process.platform === 'win32')('talking to the server', () => {
  test('the server is told what it needs, says its port and ends when asked to', async () => {
    const setup = start(`
    lines.on('line', (line) => { console.error(line); say({ status: 'upgrading' }); say({ port: 4242 }) })
    lines.on('close', () => { console.error('closed'); process.exit() })
  `)
    const steps: string[] = []
    const backend = await Backend.start(setup, (step) => steps.push(step))
    expect(backend.channel.port).toBe(4242)
    expect(steps).toEqual(['upgrading'])
    backend.moveBackups('/elsewhere')
    await backend.stop()
    const [first, second, last] = readFileSync(setup.logPath, 'utf8').trim().split('\n')
    expect(JSON.parse(first!)).toEqual({
      key: backend.channel.key,
      data_dir: setup.dataDir,
      web_dir: setup.layout.web,
      backup_dir: 'b',
      local_ai: false,
    })
    expect(JSON.parse(second!)).toEqual({ backup_dir: '/elsewhere' })
    expect(last).toBe('closed')
  })

  test('a server that does not start says why, or just ends', async () => {
    const tooNew = start(`say({ failed: 'data_too_new' }); process.exitCode = 1; lines.close()`)
    await expect(Backend.start(tooNew, () => undefined)).rejects.toMatchObject({
      failure: 'data_too_new',
    })
    const silent = start('process.exit(1)')
    await expect(Backend.start(silent, () => undefined)).rejects.toMatchObject({
      failure: 'start_failed',
    })
  })
})

test('a missing Python is a failed start', async () => {
  const setup = start('')
  setup.layout.runtime = join(setup.layout.runtime, 'gone')
  await expect(Backend.start(setup, () => undefined)).rejects.toMatchObject({
    failure: 'start_failed',
  })
})

test("the user's own Python and Semestra settings do not reach the server", () => {
  const layout = { runtime: 'r', api: 'api', web: 'w', localAi: 'ai' }
  const env = serverEnv(
    {
      PATH: '/bin',
      HTTPS_PROXY: 'p',
      PYTHONHOME: '/x',
      SEMESTRA_ENV: 'dev',
      VIRTUAL_ENV: '/v',
      FORCE_COLOR: '1',
    },
    layout,
  )
  expect(env).toMatchObject({ PATH: '/bin', HTTPS_PROXY: 'p', PYTHONUTF8: '1' })
  expect(env.PYTHONPATH).toContain('ai')
  expect(Object.keys(env)).not.toContain('PYTHONHOME')
  expect(Object.keys(env)).not.toContain('SEMESTRA_ENV')
  expect(Object.keys(env)).not.toContain('VIRTUAL_ENV')
  expect(env).toMatchObject({ NO_COLOR: '1' })
  expect(Object.keys(env)).not.toContain('FORCE_COLOR')
})
