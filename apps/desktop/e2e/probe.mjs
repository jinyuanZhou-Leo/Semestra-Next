import { spawn, execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron } from '@playwright/test'
import { setTimeout as wait } from 'node:timers/promises'
const exe = process.env.SEMESTRA_E2E_APP
const shots = join(import.meta.dirname, '../out/e2e-screens')
mkdirSync(shots, { recursive: true })
const ps = (c) => { try { return execFileSync('powershell', ['-NoProfile', '-Command', c], { encoding: 'utf8' }) } catch (e) { return String(e) } }
const shot = (n) => ps(`Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=New-Object Drawing.Bitmap 1600,1200; [Drawing.Graphics]::FromImage($b).CopyFromScreen(0,0,0,0,$b.Size); $b.Save('${join(shots, n + '.png')}')`)
const list = () => ps(`Get-Process Semestra -EA 0 | Format-Table Id,Responding,MainWindowTitle,StartTime -Auto | Out-String -Width 200; Get-CimInstance Win32_Process -Filter "Name='Semestra.exe'" | % { "$($_.ProcessId) parent $($_.ParentProcessId) $($_.CommandLine)" }`)
for (const how of ['plain', 'playwright']) {
  const root = mkdtempSync(join(tmpdir(), 'semestra 课程 1%-'))
  const env = { ...process.env, SEMESTRA_DESKTOP_DATA: root, SEMESTRA_TEST_FEED: 'http://127.0.0.1:9', SEMESTRA_TEST_KEY: 'x' }
  let first, app
  if (how === 'plain') first = spawn(exe, [], { env, stdio: 'ignore' })
  else { app = await _electron.launch({ executablePath: exe, args: [], colorScheme: null, env }); first = app.process(); await app.firstWindow() }
  await wait(12000)
  console.log(`\n######## ${how}, first ${first.pid} exit ${first.exitCode}\n${list()}`)
  const ics = join(root, '课表 1%.ics'), plain = join(root, 'a.ics')
  writeFileSync(ics, 'BEGIN:VCALENDAR\r\n'); writeFileSync(plain, 'BEGIN:VCALENDAR\r\n')
  for (const [name, args, stdio] of [['none', [], 'pipe'], ['ascii', [plain], 'pipe'], ['chinese', [ics], 'pipe'], ['chinese-ignore', [ics], 'ignore'], ['logged', ['--enable-logging=stderr', '--v=1', ics], 'pipe']]) {
    if (app) await app.evaluate(({ app }) => { globalThis.n ??= []; if (!globalThis.on) app.on('second-instance', (_e, a, _f, d) => globalThis.n.push([a, d])); globalThis.on = true })
    const began = Date.now(), second = spawn(exe, args, { env, stdio })
    let out = ''
    second.stdout?.on('data', (d) => (out += d)); second.stderr?.on('data', (d) => (out += d))
    const code = await Promise.race([new Promise((r) => second.once('exit', (c, s) => r([c, s]))), wait(30000, 'HANGS')])
    console.log(`== ${name}: pid ${second.pid} ${JSON.stringify(code)} after ${Date.now() - began} ms`)
    if (app) console.log('heard', JSON.stringify(await app.evaluate(() => globalThis.n.splice(0))))
    if (code === 'HANGS') { console.log(list()); shot(`${how}-${name}`); console.log(out.slice(0, 3000), '...', out.slice(-3000)); try { execFileSync('taskkill', ['/PID', String(second.pid), '/T', '/F']) } catch {} }
  }
  const log = join(root, 'logs/app.log'); if (existsSync(log)) console.log(readFileSync(log, 'utf8').slice(-2500))
  shot(`${how}-end`)
  try { execFileSync('taskkill', ['/PID', String(first.pid), '/T', '/F']) } catch {}
  await wait(2000)
}
process.exit(0)
