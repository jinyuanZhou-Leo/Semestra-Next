// Runs the end-to-end test again and again until a run stalls, and then looks at the app.
import { execFileSync, spawn } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const until = Date.now() + Number(process.argv[2]) * 60_000
const STALL = 150_000
const out = join(process.cwd(), 'out/hang')
mkdirSync(out, { recursive: true })
const run = (cmd, args, timeout = 40_000) => {
  try { return execFileSync(cmd, args, { encoding: 'utf8', timeout, maxBuffer: 1e9 }) }
  catch (e) { return `${cmd} failed: ${e.message}\n${e.stdout ?? ''}` }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function ask(url, expression) {
  return await new Promise((resolve) => {
    const socket = new WebSocket(url)
    const timer = setTimeout(() => { socket.close(); resolve('NO ANSWER in 8 s') }, 8000)
    socket.onerror = () => { clearTimeout(timer); resolve('socket error') }
    socket.onopen = () => socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate',
      params: { expression, awaitPromise: true, returnByValue: true, includeCommandLineAPI: true } }))
    socket.onmessage = ({ data }) => {
      const said = JSON.parse(data)
      if (said.id !== 1) return
      clearTimeout(timer); socket.close(); resolve(JSON.stringify(said.result ?? said.error))
    }
  })
}
const MAIN = `(() => { const { app, BrowserWindow, webContents } = require('electron');
  return JSON.stringify({ hidden: app.isHidden(), windows: BrowserWindow.getAllWindows().map((w) => ({ id: w.id, url: w.webContents.getURL(),
  visible: w.isVisible(), focused: w.isFocused(), min: w.isMinimized(), loading: w.webContents.isLoading(), crashed: w.webContents.isCrashed(), pid: w.webContents.getOSProcessId(), bounds: w.getBounds() })),
  handles: process.getActiveResourcesInfo() }) })()`
const PAGE = `JSON.stringify({ url: location.href, state: document.readyState, seen: document.visibilityState, text: document.body?.innerText.slice(0, 600) })`
const FRAME = `Promise.race([new Promise((r) => requestAnimationFrame(() => r('frame'))), new Promise((r) => setTimeout(() => r('no frame in 3 s'), 3000))])`
async function look(folder, tag) {
  const say = (name, text) => writeFileSync(join(folder, `${tag}-${name}.txt`), text)
  const ps = run('ps', ['-axo', 'pid,ppid,stat,etime,%cpu,command'])
  say('ps', ps)
  const main = ps.split('\n').filter((l) => /Contents\/MacOS\/Semestra( |$)/.test(l)).map((l) => l.trim().split(/\s+/)[0])
  run('screencapture', ['-x', join(folder, `${tag}-screen.png`)])
  let asked = ''
  for (const pid of main) {
    say(`sample-${pid}`, run('sample', [pid, '3', '-mayDie']))
    const ports = new Set([...run('lsof', ['-nP', '-a', '-p', pid, '-iTCP', '-sTCP:LISTEN']).matchAll(/:(\d+) \(LISTEN\)/g)].map((m) => m[1]))
    for (const port of ports) {
      let list
      try { list = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(8000) })).json() }
      catch (e) { asked += `${pid}:${port} ${e}\n`; continue }
      for (const t of list) {
        asked += `\n${pid}:${port} ${t.type} ${t.url}\n`
        if (!t.webSocketDebuggerUrl) { asked += 'no debugger url\n'; continue }
        if (t.type === 'node') asked += (await ask(t.webSocketDebuggerUrl, MAIN)) + '\n'
        else if (t.type === 'page') asked += (await ask(t.webSocketDebuggerUrl, PAGE)) + '\n' + (await ask(t.webSocketDebuggerUrl, FRAME)) + '\n'
      }
    }
  }
  say('asked', asked)
  for (const name of readdirSync(tmpdir()).filter((n) => n.startsWith('semestra ')))
    if (existsSync(join(tmpdir(), name, 'logs'))) cpSync(join(tmpdir(), name, 'logs'), join(folder, `${tag}-logs`), { recursive: true })
  console.log(asked)
}
for (let n = 1; Date.now() < until - 5 * 60_000; n++) {
  const folder = join(out, String(n)); mkdirSync(folder)
  const steps = join(folder, 'steps.txt'); writeFileSync(steps, '')
  const began = Date.now()
  const child = spawn('pnpm', ['exec', 'playwright', 'test', '-c', 'e2e', `--reporter=${import.meta.dirname}/steps.mjs`],
    { stdio: 'inherit', env: { ...process.env, HANG_STEPS: steps } })
  let code
  child.on('exit', (c) => (code = c ?? 1))
  let hung = false
  while (code === undefined && !hung) {
    await sleep(2000)
    hung = Date.now() - statSync(steps).mtimeMs > STALL
  }
  console.log(`run ${n}: ${hung ? 'HUNG' : `exit ${code}`} after ${Math.round((Date.now() - began) / 1000)} s`)
  if (hung) {
    console.log(readFileSync(steps, 'utf8').split('\n').slice(-25).join('\n'))
    await look(folder, 'a')
    await sleep(20_000)
    await look(folder, 'b')
    process.exit(1)
  }
  if (code) console.log(readFileSync(steps, 'utf8').split('\n').slice(-12).join('\n'))
}
