import type { BrowserWindow } from 'electron'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import {
  _electron,
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page,
} from '@playwright/test'
import type { DesktopSignIn } from '@semestra/desktop-bridge'
import { inc } from 'semver'
import { onboard } from '../../web/e2e/helpers.ts'
import { Feed } from './feed.ts'

/** The smallest PDF with a page. */
const PDF = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]>>endobj
trailer<</Root 1 0 R>>
`

const feed = new Feed()
// Named the way people name things.
const root = mkdtempSync(join(tmpdir(), 'semestra 课程 1%-'))
const installed = process.env.SEMESTRA_E2E_APP

let app: ElectronApplication
let page: Page

// Without a sandbox only where Linux has none to give: in a container, as root.
const args = [
  ...(installed ? [] : [join(import.meta.dirname, '..')]),
  ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
]
const env = () => ({
  ...(process.env as Record<string, string>),
  SEMESTRA_DESKTOP_DATA: root,
  SEMESTRA_TEST_FEED: feed.url,
  SEMESTRA_TEST_KEY: feed.publicKey,
})

async function launch(): Promise<void> {
  app = await _electron.launch({
    executablePath: installed,
    args,
    // The theme the app chose, instead of a light one.
    colorScheme: null,
    env: env(),
  })
  page = await app.firstWindow()
  // Electron would show a dialog and wait for someone to close it. What went wrong is in `app.log`.
  await app.evaluate(({ app }) => void process.on('uncaughtException', () => app.exit(1)))
}

test.beforeAll(() => feed.start())
test.afterAll(async () => {
  await app?.close()
  feed.stop()
  for (const folder of [root, feed.folder]) rmSync(folder, { recursive: true, maxRetries: 5 })
})
// oxlint-disable-next-line no-empty-pattern -- Playwright reads the pattern
test.afterEach(async ({}, info) => {
  if (info.status !== info.expectedStatus) {
    // In the output, where CI shows them.
    for (const name of ['app.log', 'server.log']) {
      const log = join(root, 'logs', name)
      if (existsSync(log)) console.log(`--- ${name}\n${readFileSync(log, 'utf8').slice(-6000)}`)
    }
    // Last: an app that is gone has neither.
    console.log(`--- the page\n${await page.locator('body').innerText()}`)
    await info.attach('window', { body: await page.screenshot(), contentType: 'image/png' })
  }
})

/**
 * The window whose address begins with this, once it is there. Not the next one to appear: that
 * may be the hidden one the app keeps ready (M19 §6).
 */
async function windowAt(address: string): Promise<Page> {
  const from = new URL(address, 'app://semestra/').href
  const find = () => app.windows().find((one) => one.url().startsWith(from))
  await expect.poll(find).toBeDefined()
  return find()!
}

/** Opens the settings at a group, as a link does; they have a window of their own. */
const settings = async (group: string) => {
  // The page loads again: what a test does with it next is for the new one.
  const loaded = page.waitForEvent('load')
  await page.evaluate((to) => {
    location.search = `?settings=account/${to}`
  }, group)
  await loaded
  const window = await windowAt('/window/settings')
  await expect(window).toHaveURL(new RegExp(`settings=account(/|%2F)${group}`))
  return window
}

/** Chooses a command in the app's menus, once the page has put it there. */
const choose = (menu: string, label: string) =>
  expect
    .poll(() =>
      app.evaluate(
        ({ Menu }, [menu, label]) => {
          const items = (from: Electron.Menu | null | undefined, name: string) =>
            from?.items.find((item) => item.label === name && item.enabled)
          const item = items(items(Menu.getApplicationMenu(), menu)?.submenu, label)
          item?.click()
          return item !== undefined
        },
        [menu, label] as const,
      ),
    )
    .toBe(true)

async function openAbout(): Promise<Page> {
  await choose('Semestra', 'About Semestra')
  return windowAt('app://about/')
}

/** Keeps what the screen shows, with what the system draws, for people to look at (M19 §7). */
async function look(name: string): Promise<void> {
  await page.waitForTimeout(1000)
  const png = await app.evaluate(async ({ desktopCapturer }) => {
    const size = { width: 1920, height: 1200 }
    const [screen] = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size })
    return screen?.thumbnail.toPNG().toString('base64')
  })
  const folder = join(import.meta.dirname, '../out/e2e-screens')
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, `${process.platform}-${name}.png`), png ?? '', 'base64')
}

/** Updates to what was just published, from the settings. */
async function update(opened: Page): Promise<void> {
  await opened.getByRole('button', { name: 'Check for updates' }).click()
  await opened.getByRole('button', { name: 'Restart' }).click({ timeout: 60_000 })
}

/** Code that cannot start. */
const breakIt = (api: string) => {
  rmSync(join(api, 'src/semestra/__pycache__'), { recursive: true })
  writeFileSync(join(api, 'src/semestra/desktop.py'), 'raise SystemExit("broken")\n')
}

/** A site to sign in to: `/login` signs in at once, as a school that already knows the user. */
async function site() {
  const seen: string[] = []
  /** What the other host was asked for, besides its own pages. */
  const elsewhere: string[] = []
  const server = createServer((request, response) => {
    const cookie = request.headers.cookie ?? ''
    if (request.url === '/login') {
      seen.push(cookie)
      response.setHeader('set-cookie', ['session=in; HttpOnly', 'csrf=a%3D%3D'])
      response.setHeader('content-type', 'text/html')
      return response.end('<title>Not the address</title>Signed in')
    }
    if (request.url === '/moved') {
      const { port } = server.address() as AddressInfo
      response.writeHead(302, { location: `http://localhost:${port}/login` })
      return response.end()
    }
    // The school's own sign-in server, on a host Canvas has no cookies on.
    if (request.url === '/sso') {
      const { port } = server.address() as AddressInfo
      response.writeHead(302, { location: `http://localhost:${port}/idp` })
      return response.end()
    }
    if (request.url === '/idp') {
      response.setHeader('content-type', 'text/html')
      return response.end('<link rel="icon" href="data:,">Password')
    }
    if (request.headers.host?.startsWith('localhost')) elsewhere.push(request.url ?? '')
    if (request.url === '/authorize') {
      response.writeHead(302, { location: 'https://sso.invalid/back?code=abc' })
      return response.end()
    }
    if (!cookie.includes('session=in')) return response.writeHead(401).end()
    const forged = request.method === 'POST' && request.headers['x-csrf'] !== 'a=='
    if (request.url === '/api/cut') return request.socket.destroy()
    if (request.url === '/api/strict') {
      let body = ''
      request.on('data', (part) => (body += part))
      return request.on('end', () => response.writeHead(body === '"short"' ? 200 : 400).end(body))
    }
    if (request.method !== 'POST') response.setHeader('content-type', 'application/json')
    response.writeHead(forged ? 422 : 200).end(request.method === 'POST' ? 'made' : '{}')
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const { port } = server.address() as AddressInfo
  return { url: `http://127.0.0.1:${port}`, server, seen, elsewhere }
}

test('from the first download to a failed update', async () => {
  const next = inc(feed.version, 'patch')!
  const broken = inc(next, 'patch')!

  await test.step('the first start says when it fails; then it opens, without signing in', async () => {
    await launch()
    await expect(page.getByText('Couldn’t download Semestra')).toBeVisible({ timeout: 60_000 })
    await feed.publish('0.0.1', breakIt)
    const about = await openAbout()
    await expect(about.getByText('Couldn’t download Semestra')).toBeVisible()
    await about.getByRole('button', { name: 'Check for Updates' }).click()
    await expect(page.getByText('Semestra couldn’t start')).toBeVisible({
      timeout: 400_000,
    })
    await expect(about.getByText('Semestra couldn’t start')).toBeVisible()
    await about.close()
    expect(feed.asked.map((name) => name.split('-')[0])).toEqual(['app', 'runtime'])
    await feed.publish(feed.version)
    await page.getByRole('button', { name: 'Try again' }).click()
    await expect(page).toHaveURL(/\/onboarding/, { timeout: 90_000 })
    expect(feed.asked.slice(2)).toEqual([`app-${feed.version}.tar.zst`])
    // What was downloaded is unpacked once, and not kept in the browser's cache as well.
    expect(await app.evaluate(({ session }) => session.defaultSession.getCacheSize())).toBeLessThan(
      5_000_000,
    )
  })

  let term = ''
  await test.step('a term, a course and a file, also in a window of its own', async () => {
    // Nothing is filled in, not even the name of the computer's user.
    await expect(page.getByLabel('Name')).toHaveValue('')
    await page.getByLabel('Name').fill('Ada')
    term = await onboard(page)
    await expect(page.getByText('Ada', { exact: true }).first()).toBeVisible()
    await page
      .getByRole('link', { name: /APS105H1/ })
      .first()
      .click()
    await expect(page).toHaveURL(/\/c\/[^/?]+/)
    await page.goto(`${page.url().replace(/[?#].*/, '')}/files`)
    await page
      .locator('input[type=file]')
      .first()
      .setInputFiles({ name: '讲义 1%.pdf', mimeType: 'application/pdf', buffer: Buffer.from(PDF) })
    await page.getByRole('button', { name: '讲义 1%.pdf', exact: true }).click()
    const preview = await windowAt('/window/file/')
    await expect(preview.locator('canvas').first()).toBeVisible()
    await expect(preview).toHaveTitle('讲义 1%.pdf')
    // The page it was opened from stays, and takes any other page.
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await look('file')
    await preview.getByRole('button', { name: 'Open in…' }).click()
    await preview.getByRole('menuitem', { name: 'Open in new tab' }).click()
    const window = await windowAt('/files/')
    await expect(window).toHaveURL(/^app:\/\/semestra\/files\/.+\/content/)
    // Chromium's PDF viewer, an extension of its own in the page.
    await expect.poll(() => window.frames().length).toBeGreaterThan(1)
    expect(await window.evaluate(() => 'semestraDesktop' in globalThis)).toBe(false)
    await window.close()
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()
        .find((one) => one.webContents.getURL().includes('/window/file/'))
        ?.close()
    })
    // Its page has a moment to save.
    await expect.poll(() => preview.isClosed(), { timeout: 15_000 }).toBe(true)
  })

  await test.step('a sign-in on another site, in a window that cannot reach the app', async () => {
    const { url, server, seen, elsewhere: unasked } = await site()
    const signIn = (request: object) =>
      page.evaluate((request) => window.semestraDesktop!.signIn!(request as DesktopSignIn), request)
    const signedIn = {
      url: `${url}/login`,
      check: '/api/self',
      request: { path: '/api/token', body: {}, csrf: { cookie: 'csrf', header: 'x-csrf' } },
    }
    expect(await signIn(signedIn)).toEqual({ status: 200, body: 'made' })
    // Nothing is kept for the next one.
    expect(await signIn(signedIn)).toEqual({ status: 200, body: 'made' })
    expect(seen).toEqual(['', ''])
    // A body the site finds too much gives way to the other one.
    const strict = {
      path: '/api/strict',
      body: 'long',
      fallback: 'short',
      csrf: signedIn.request.csrf,
    }
    expect(await signIn({ ...signedIn, request: strict })).toEqual({ status: 200, body: '"short"' })
    // No answer ends the sign-in, and the next one starts.
    const cut = { ...signedIn, request: { ...signedIn.request, path: '/api/cut' } }
    expect(await signIn(cut)).toEqual({ status: 0, body: '' })
    // An address that does not open ends it, and so does being signed in somewhere else.
    expect(await signIn({ ...signedIn, url: 'http://127.0.0.1:1/login' })).toEqual({
      unreachable: true,
    })
    // Nothing is asked of a sign-in server while the user types their password there.
    const typing = signIn({ ...signedIn, url: `${url}/sso` })
    await page.waitForTimeout(3000)
    await page.evaluate(() => window.semestraDesktop!.cancelSignIn!())
    expect(await typing).toBeNull()
    expect(unasked).toEqual([])
    const elsewhere = url.replace('127.0.0.1', 'localhost')
    expect(await signIn({ ...signedIn, url: `${url}/moved` })).toEqual({ movedTo: elsewhere })
    // The address it ends on is taken back without being loaded.
    expect(
      await signIn({ url: `${url}/authorize`, redirect: 'https://sso.invalid/back?' }),
    ).toEqual({ url: 'https://sso.invalid/back?code=abc' })

    await page.evaluate((to) => {
      const scope = globalThis as { left?: unknown }
      void window.semestraDesktop!.signIn!({ url: to, redirect: 'never:' }).then((result) => {
        scope.left = result
      })
    }, `${url}/login`)
    const foreign = await windowAt(url)
    await expect(foreign.getByText('Signed in')).toBeVisible()
    expect(await foreign.evaluate(() => 'semestraDesktop' in globalThis)).toBe(false)
    // The title says which site it is, whatever the page calls itself.
    const title = () =>
      app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()
          .find((one) => one.webContents.getURL().startsWith('http://'))
          ?.getTitle(),
      )
    await expect.poll(title).toBe(new URL(url).host)
    await foreign.close()
    await expect.poll(() => page.evaluate(() => (globalThis as { left?: unknown }).left)).toBe(null)

    // The page can take its window back.
    await page.evaluate((to) => {
      void window.semestraDesktop!.signIn!({ url: to, redirect: 'never:' })
    }, `${url}/login`)
    const taken = await windowAt(url)
    const closed = taken.waitForEvent('close')
    await page.evaluate(() => window.semestraDesktop!.cancelSignIn!())
    await closed
    server.closeAllConnections()
    server.close()
  })

  await test.step('files go to other apps, and come from them', async () => {
    const row = page.getByRole('row', { name: /讲义/ })
    // What the system would do with them, kept to look at.
    await app.evaluate(({ shell }) => {
      const kept = globalThis as { given?: string[] }
      shell.openPath = async (path) => {
        kept.given = [path]
        return ''
      }
    })
    const main = await app.browserWindow(page)
    await main.evaluate((window: BrowserWindow) => {
      const kept = globalThis as { given?: string[] }
      window.webContents.startDrag = ({ files, icon }) => {
        if (typeof icon === 'string' || icon.isEmpty()) throw new Error('macOS needs an icon')
        kept.given = files
      }
    })
    const given = async () => {
      const take = () =>
        app.evaluate(() => {
          const kept = globalThis as { given?: string[] }
          const files = kept.given
          delete kept.given
          return files ?? null
        })
      let files: string[] | null = null
      await expect.poll(async () => (files = await take())).not.toBeNull()
      expect(files!.map((path) => basename(path))).toEqual(['讲义 1%.pdf'])
      expect(readFileSync(files![0]!, 'utf8')).toBe(PDF)
      return files![0]!
    }
    await row.getByRole('button', { name: /Actions/ }).click()
    await page.getByRole('menuitem', { name: 'Open in default app' }).click()
    await given()

    const { x, y } = (await row
      .getByRole('button', { name: '讲义 1%.pdf', exact: true })
      .boundingBox())!
    await page.mouse.move(x + 5, y + 5)
    await page.mouse.down()
    await page.mouse.move(x + 30, y + 30, { steps: 3 })
    await page.mouse.move(0, y + 30, { steps: 5 })
    const copy = await given()
    await page.mouse.up()
    // The page tells its own copies from other files.
    await page.evaluate(() => {
      const input = Object.assign(document.createElement('input'), { type: 'file', id: 'dropped' })
      document.body.append(input)
    })
    const isCopy = async (path: string) => {
      await page.locator('#dropped').setInputFiles(path)
      // Without a UTF-8 locale Chromium leaves out a name like these.
      const names = () =>
        page.evaluate(() =>
          [...document.querySelector<HTMLInputElement>('#dropped')!.files!].map((f) => f.name),
        )
      await expect.poll(names).toEqual([basename(path)])
      return page.evaluate(() => {
        const { files } = document.querySelector<HTMLInputElement>('#dropped')!
        return window.semestraDesktop!.files!.areCopies([...files!])
      })
    }
    expect(await isCopy(copy)).toBe(true)
    // Marked like a browser's downloads.
    if (process.platform === 'darwin')
      expect(
        execFileSync('/usr/bin/xattr', ['-p', 'com.apple.quarantine', copy], { encoding: 'utf8' }),
      ).toMatch(/^0081;/)
    if (process.platform === 'win32')
      expect(readFileSync(`${copy}:Zone.Identifier`, 'utf8')).toContain('ZoneId=3')
    const calendar = join(root, '课表 1%.ics')
    writeFileSync(calendar, 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n')
    expect(await isCopy(calendar)).toBe(false)
    await page.evaluate(() => document.querySelector('#dropped')!.remove())

    // Opened with Semestra while it runs: Windows and Linux start it again for that.
    // Not `app.process()`: on Windows that is the shell Playwright starts it in.
    const program = await app.evaluate(({ app }) => app.getPath('exe'))
    const again = spawn(program, [...args, calendar], { env: env() })
    const ended = once(again, 'exit', { signal: AbortSignal.timeout(60_000) })
    expect(await ended).toEqual([0, null])
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByText('课表 1%.ics')).toBeVisible()
    await expect(dialog.getByText(/^Import into APS105H1/)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
  })

  await test.step('the page leaves room for the window buttons and has its commands in the menus', async () => {
    await page.goto(`app://semestra${term}`)
    const sidebar = page.getByRole('button', { name: 'Collapse sidebar' })
    await expect(sidebar).toBeVisible()
    // Where the system leaves the window's top row to the page.
    const free = await page.evaluate(() => {
      const probe = document.createElement('div')
      probe.style.cssText =
        'position:fixed;left:env(titlebar-area-x);width:env(titlebar-area-width);height:1px'
      document.body.append(probe)
      const { left, right } = probe.getBoundingClientRect()
      probe.remove()
      return { left, right: window.innerWidth - right }
    })
    expect(process.platform === 'darwin' ? free.left : free.right).toBeGreaterThan(40)
    expect((await sidebar.boundingBox())!.x).toBeGreaterThan(free.left)
    await look('window')

    // macOS's buttons are wider than the icon rail: a line closes the row under them, and the
    // rail starts below it.
    if (process.platform === 'darwin') {
      const top = page.locator('[data-slot="sidebar-container"] [data-window-bar]')
      const header = page.locator('[data-slot="sidebar-inset"] > header')
      await sidebar.click()
      await expect(header).toHaveCSS('border-bottom-width', '1px')
      await expect(top).toHaveCSS('border-bottom-width', '1px')
      await look('window-collapsed')
      await page.getByRole('button', { name: 'Expand sidebar' }).click()
      await expect(header).toHaveCSS('border-bottom-width', '0px')
    }

    await choose('File', 'New Task')
    await expect(page.getByRole('textbox', { name: 'New task' })).toBeFocused()
    await choose('Go', 'Back')
    await expect(page).toHaveURL(`app://semestra${term}`)

    // Only what is in the top row is kept from dragging the window: a page scrolls under it.
    const region = (of: Locator) =>
      of.evaluate((el) => getComputedStyle(el).getPropertyValue('app-region'))
    expect(await region(sidebar)).toBe('no-drag')
    expect(await region(page.getByRole('link', { name: /APS105H1/ }).first())).toBe('none')

    const about = await openAbout()
    await expect(about.getByText(`Version ${feed.version}`)).toBeVisible()
    await expect(about.getByRole('button', { name: 'Check for Updates' })).toBeEnabled()
    await look('about')
    await about.getByRole('button', { name: 'Changelog' }).click()
    await expect((await windowAt('/window/settings')).getByText('Full changelog')).toBeVisible()
    await about.close()

    const general = await settings('preferences')
    await general.getByRole('radio', { name: 'Dark' }).click()
    await expect.poll(() => app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe('dark')
    await look('settings-dark')
  })

  await test.step('the icon in the menu bar or tray shows what is next, and can be hidden', async () => {
    const program = /\/p\/[^/]+/.exec(term)![0]
    await page.evaluate(async (id) => {
      const due_date = new Date().toISOString().slice(0, 10)
      const answer = await fetch(`/programs/${id}/tasks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Read chapter 5', due_date }),
      })
      if (!answer.ok) throw new Error(await answer.text())
    }, program.slice(3))
    type Held = { icon?: Electron.Tray; menu?: Electron.Menu | null }
    // No test can click what the system shows there: this takes hold of the icon as it is made.
    await app.evaluate(({ Tray }) => {
      const held = ((globalThis as { held?: Held }).held = {} as Held)
      const { on, setContextMenu } = Tray.prototype
      Tray.prototype.on = function (this: Electron.Tray, ...args: unknown[]) {
        held.icon = this
        return Reflect.apply(on, this, args)
      }
      Tray.prototype.setContextMenu = function (menu) {
        held.menu = menu
        setContextMenu.call(this, menu)
      }
    })
    const menuItems = () =>
      app.evaluate(() =>
        (globalThis as { held?: Held }).held?.menu?.items.map((item) => item.label).join('\n'),
      )
    const icon = (await settings('desktop')).getByRole('switch', {
      name: process.platform === 'darwin' ? 'Show in the menu bar' : 'Show in the system tray',
    })
    await icon.click()
    await expect(icon).not.toBeChecked()
    await icon.click()
    await expect(icon).toBeChecked()
    if (process.platform === 'linux') {
      await expect.poll(menuItems).toContain('Read chapter 5 · ')
      expect(await menuItems()).toMatch(/Open Semestra\nQuit Semestra$/)
      await app.evaluate(() =>
        (globalThis as { held?: Held }).held?.menu?.items
          .find((item) => item.label.startsWith('Read chapter 5'))
          ?.click(),
      )
    } else {
      const mouse = (event: string) =>
        app.evaluate((_app, name) => {
          ;(globalThis as { held?: Held }).held?.icon?.emit(name)
        }, event)
      // Once the main window's page, which opening the settings loaded anew, has said what to show.
      await expect
        .poll(async () => {
          await mouse('mouse-enter')
          return app.windows().some((one) => one.url().includes('/window/today/'))
        })
        .toBe(true)
      const panel = await windowAt('/window/today/')
      await mouse('click')
      await expect(panel.getByRole('button', { name: 'Read chapter 5' })).toBeVisible()
      const window = await app.browserWindow(panel)
      const height = () =>
        panel.evaluate(() => document.querySelector('footer')!.getBoundingClientRect().bottom)
      await expect.poll(() => window.evaluate((one) => one.isVisible())).toBe(true)
      await expect
        .poll(
          async () => (await window.evaluate((one) => one.getContentSize()[1]))! - (await height()),
        )
        .toBeLessThan(2)
      await look('panel')
      await panel.getByRole('button', { name: 'Read chapter 5' }).click()
      await expect.poll(() => window.evaluate((one) => one.isVisible())).toBe(false)
    }
    await expect(page.getByRole('dialog')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
  })

  let connect = async (_token?: string) => 0
  let token = ''
  await test.step('an AI client connects with a token once that is turned on', async () => {
    const opened = await settings('api-mcp')
    await expect(opened.getByRole('button', { name: 'New connection' })).toHaveCount(0)
    await opened.getByRole('switch', { name: 'Enable API and MCP server' }).click()
    await expect(opened.getByRole('button', { name: 'New connection' }).first()).toBeVisible()
    await look('connections')
    // The window kept ready for the next time heard of it, too.
    await opened.close()
    await windowAt('/window/spare')
    const again = await settings('api-mcp')
    await expect(again.getByRole('button', { name: 'New connection' }).first()).toBeVisible()
    const given = await page.evaluate(async () => {
      const made = await fetch('/account/tokens', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Codex', scopes: ['read'] }),
      })
      const me = await (await fetch('/account/me')).json()
      return {
        token: (await made.json()).token as string,
        origin: me.connect_origin as string,
      }
    })
    token = given.token
    expect(given.origin).toBe('http://127.0.0.1:16180')
    connect = async (token) => {
      const headers: HeadersInit = token ? { authorization: `Bearer ${token}` } : {}
      return (await fetch(`${given.origin}/account/me`, { headers })).status
    }
    expect(await connect()).toBe(401)
    expect(await connect(token)).toBe(200)
  })

  await test.step('the page hears that the computer woke up', async () => {
    const woke = page.evaluate(
      () => new Promise<void>((resolve) => window.semestraDesktop!.onWake!(resolve)),
    )
    await app.evaluate(({ powerMonitor }) => void powerMonitor.emit('resume'))
    await woke
  })

  await test.step('a backup is saved to a file', async () => {
    const saved = join(root, 'backup.zip')
    // Instead of the system's dialog.
    await app.evaluate(({ session }, path) => {
      session.defaultSession.once('will-download', (_event, item) => item.setSavePath(path))
    }, saved)
    const opened = await settings('data')
    await opened.getByRole('button', { name: 'Export', exact: true }).click()
    await opened.getByRole('button', { name: 'Download' }).first().click({ timeout: 60_000 })
    await expect.poll(() => existsSync(saved)).toBe(true)
  })

  await test.step('local AI is downloaded when it is turned on', async () => {
    feed.asked.length = 0
    // What the app's icon shows of it.
    const main = await app.browserWindow(page)
    await main.evaluate((window) => {
      const kept = globalThis as { shares?: number[] }
      kept.shares = []
      window.setProgressBar = (share: number) => void kept.shares!.push(share)
    })
    const opened = await settings('ai-models')
    await opened
      .getByRole('switch', { name: 'Read scans and search files on this computer' })
      .click()
    await opened.getByRole('button', { name: 'Restart' }).click({ timeout: 400_000 })
    await expect(opened.getByText('Works offline')).toBeVisible({
      timeout: 60_000,
    })
    expect(feed.asked.map((name) => name.slice(0, 8))).toEqual(['local-ai'])
    const shares = await app.evaluate(() => (globalThis as { shares?: number[] }).shares!)
    expect(shares.some((share) => share > 0 && share < 1)).toBe(true)
    expect(shares.at(-1)).toBe(-1)
    const local = await page.evaluate(async () => {
      const answer = await (await fetch('/ai/status')).json()
      return (answer.local as { purpose: string }[]).map(({ purpose }) => purpose)
    })
    expect(local).toEqual(['ocr', 'embedding'])
  })

  await test.step('an update keeps the data and downloads only what changed', async () => {
    await feed.publish(next)
    feed.asked.length = 0
    const opened = await settings('desktop')
    await update(opened)
    await expect(opened.getByText(new RegExp(`^${next} ·`))).toBeVisible({ timeout: 90_000 })
    expect(feed.asked).toEqual([`app-${next}.tar.zst`])
    await page.goto(`app://semestra${term}`)
    await expect(page.getByRole('link', { name: /APS105H1/ }).first()).toBeVisible()
    // The AI client goes on with what it has.
    expect(await connect(token)).toBe(200)
  })

  await test.step('a version that cannot start gives way to the one before', async () => {
    await feed.publish(broken, breakIt)
    const opened = await settings('desktop')
    await update(opened)
    await expect(opened.getByText(`${broken} couldn’t start here`)).toBeVisible({ timeout: 90_000 })
    await expect(opened.getByText(new RegExp(`^${next} ·`))).toBeVisible()
  })

  await test.step('starting that fails shows, also with the main window closed', async () => {
    const opened = await settings('desktop')
    const main = await app.browserWindow(page)
    await main.evaluate((window) => window.close())
    expect(await main.evaluate((window) => window.isVisible())).toBe(false)
    const components = join(root, 'components')
    for (const name of readdirSync(components).filter((entry) => entry.startsWith('app-')))
      rmSync(join(components, name, 'api/src/semestra/desktop.py'), { force: true })
    await opened.evaluate(() => window.semestraDesktop!.restart())
    await expect.poll(() => main.evaluate((window) => window.isVisible())).toBe(true)
    await expect(page.getByText('Semestra couldn’t start')).toBeVisible({ timeout: 60_000 })
    // It downloads a fresh copy, Python too, which takes Windows as long to unpack as at first.
    await page.getByRole('button', { name: 'Try again' }).click()
    // As long as the first download: unpacking is slow on Windows.
    await expect(page.getByRole('link', { name: /APS105H1/ }).first()).toBeVisible({
      timeout: 400_000,
    })
  })

  await test.step('a window is ready before it is asked for, and opens where it was left', async () => {
    const shown = (path: string) =>
      app.evaluate(({ BrowserWindow }, part) => {
        const window = BrowserWindow.getAllWindows().find((one) =>
          one.webContents.getURL().includes(part),
        )
        return window && { visible: window.isVisible(), bounds: window.getBounds() }
      }, path)
    const close = () =>
      app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()
          .find((one) => one.webContents.getURL().includes('/window/settings'))
          ?.close(),
      )
    // As the page asks for it. Not `settings`: that loads the main page again, and the spare window
    // goes with the commands of the page before.
    const open = async () => {
      await page.evaluate(() =>
        window.semestraDesktop!.openWindow({
          url: '/window/settings?settings=account/preferences',
          width: 900,
          height: 700,
          name: 'settings',
        }),
      )
      return windowAt('/window/settings')
    }
    let opened!: Page
    // One still loading is not used: then another try has it ready.
    await expect(async () => {
      const spare = await windowAt('/window/spare')
      expect((await shown('/window/spare'))!.visible).toBe(false)
      opened = await open()
      if (opened === spare) return
      await close()
      await expect.poll(() => opened.isClosed(), { timeout: 15_000 }).toBe(true)
      throw new Error('the settings opened in a new window')
    }).toPass({ timeout: 60_000 })
    await expect(opened.getByRole('radio', { name: 'Dark' })).toBeVisible()
    await expect.poll(async () => (await shown('/window/settings'))?.visible).toBe(true)
    const left = await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find((one) =>
        one.webContents.getURL().includes('/window/settings'),
      )!
      window.setBounds({ x: 60, y: 80, width: 820, height: 610 })
      return window.getBounds()
    })
    await close()
    await expect.poll(() => opened.isClosed(), { timeout: 15_000 }).toBe(true)
    // And there is another one for the next.
    await windowAt('/window/spare')
    await open()
    await expect.poll(async () => (await shown('/window/settings'))?.bounds).toEqual(left)

    // Its page goes just as the window is taken: it is loaded again, not left empty.
    await close()
    await expect.poll(() => app.windows().some((one) => /settings/.test(one.url()))).toBe(false)
    const taken = await app.browserWindow(await windowAt('/window/spare'))
    await taken.evaluate((window: BrowserWindow) => window.webContents.forcefullyCrashRenderer())
    await page.evaluate(() =>
      window.semestraDesktop!.openWindow({
        url: '/window/settings?settings=account/preferences',
        width: 900,
        height: 700,
        name: 'settings',
      }),
    )
    await expect
      .poll(() =>
        app.evaluate(async ({ BrowserWindow }) => {
          const seen = BrowserWindow.getAllWindows().filter(
            (one) => one.isVisible() && one.webContents.getURL().includes('/window/'),
          )
          const texts = seen.map((one) =>
            one.webContents.executeJavaScript('document.body.innerText').catch(() => ''),
          )
          return (await Promise.all(texts)).join() as string
        }),
      )
      .toContain('Dark')
    await close()
    await expect.poll(() => shown('/window/settings')).toBeUndefined()

    // A window that goes just after its page does is not loaded again.
    const gone = await app.browserWindow(await windowAt('/window/spare'))
    await gone.evaluate(async (window: BrowserWindow) => {
      const { webContents: contents } = window
      const destroyed = new Promise<void>((resolve) => {
        contents.once('destroyed', () => resolve())
      })
      contents.once('render-process-gone', () => window.destroy())
      contents.forcefullyCrashRenderer()
      await destroyed
      // Long enough for what was to load it.
      await new Promise((resolve) => setTimeout(resolve, 100))
    })
  })

  await test.step('it ends when the page closes itself, and comes back where it was', async () => {
    // Typed just before: saved all the same.
    const opened = await settings('account')
    await opened.getByLabel('Name').fill('Ada Lovelace')
    // Where a window still open was left counts too.
    const left = { x: 90, y: 70, width: 840, height: 620 }
    await (
      await app.browserWindow(opened)
    ).evaluate((window: BrowserWindow, bounds) => window.setBounds(bounds), left)
    const ended = once(app.process(), 'exit')
    await page.evaluate(() => void setTimeout(() => window.close()))
    expect(await ended).toEqual([0, null])
    await launch()
    await expect(page.getByRole('link', { name: /APS105H1/ }).first()).toBeVisible()
    await expect(page.getByText('Ada Lovelace').first()).toBeVisible()
    expect(readdirSync(join(root, 'components')).toSorted()).toHaveLength(4)
    const again = await app.browserWindow(await settings('account'))
    await expect
      .poll(() => again.evaluate((window: BrowserWindow) => window.getBounds()))
      .toEqual(left)
  })

  await test.step('a full disk keeps neither a window nor the app open', async () => {
    const opened = await settings('account')
    // Nothing can be written over a folder.
    const inTheWay = join(root, 'settings.json.partial')
    mkdirSync(inTheWay)
    const inWindow = await app.browserWindow(opened)
    await inWindow.evaluate((window: BrowserWindow) => window.close())
    await expect.poll(() => opened.isClosed()).toBe(true)

    await page.evaluate(() =>
      window.semestraDesktop!.openWindow({
        url: '/window/settings?settings=account/preferences',
        width: 900,
        height: 700,
        name: 'settings',
      }),
    )
    const again = await app.browserWindow(await windowAt('/window/settings'))
    await expect
      .poll(() => again.evaluate((window: BrowserWindow) => window.isVisible()))
      .toBe(true)
    const ended = once(app.process(), 'exit')
    // Else it would stay for good.
    const late = setTimeout(() => app.process().kill('SIGKILL'), 30_000)
    await app.evaluate(({ app }) => app.quit())
    expect(await ended).toEqual([0, null])
    clearTimeout(late)
    rmdirSync(inTheWay)
    await launch()
    await expect(page.getByText('Ada Lovelace').first()).toBeVisible()
  })

  await test.step('with the account every other window goes', async () => {
    const opened = await settings('account')
    await page.evaluate(() =>
      window.semestraDesktop!.openWindow({ url: '/window/file/gone', width: 800, height: 600 }),
    )
    await windowAt('/window/file/')
    await opened.getByRole('button', { name: 'Delete account' }).click()
    const dialog = opened.getByRole('alertdialog')
    await dialog.getByRole('textbox').fill('delete my account')
    await dialog.getByRole('checkbox').click()
    await dialog.getByRole('button', { name: 'Delete account' }).click()
    await expect(page).toHaveURL(/\/onboarding/, { timeout: 30_000 })
    const others = () =>
      app.windows().filter((one) => /\/window\/(settings|file)/.test(one.url())).length
    await expect.poll(others).toBe(0)
  })

  const main = await app.browserWindow(page)
  await test.step('a page that crashed comes back', async () => {
    const crashed = page.waitForEvent('crash')
    // Playwright has no use for a page after that: the app says what its window shows.
    const inWindow = <T>(script: string) =>
      main.evaluate(
        (window: BrowserWindow, code) => window.webContents.executeJavaScript(code) as Promise<T>,
        script,
      )
    await main.evaluate((window: BrowserWindow) => window.webContents.forcefullyCrashRenderer())
    await crashed
    await expect
      .poll(() => inWindow<string>('document.body.innerText').catch(() => ''), { timeout: 30_000 })
      .toContain('Welcome to Semestra')
  })

  await test.step('it ends although a page hangs', async () => {
    const ended = once(app.process(), 'exit')
    // Else it would stay for good.
    const late = setTimeout(() => app.process().kill('SIGKILL'), 30_000)
    await main.evaluate((window: BrowserWindow) => {
      void window.webContents.executeJavaScript('for (;;);')
    })
    await app.evaluate(({ app }) => app.quit())
    expect(await ended).toEqual([0, null])
    clearTimeout(late)
  })
})
