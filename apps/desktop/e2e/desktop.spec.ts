import { once } from 'node:events'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  _electron,
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page,
} from '@playwright/test'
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

async function launch(): Promise<void> {
  // Without a sandbox only where Linux has none to give: in a container, as root.
  const args = [
    ...(installed ? [] : [join(import.meta.dirname, '..')]),
    ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
  ]
  app = await _electron.launch({
    executablePath: installed,
    args,
    // The theme the app chose, instead of a light one.
    colorScheme: null,
    env: {
      ...(process.env as Record<string, string>),
      SEMESTRA_DESKTOP_DATA: root,
      SEMESTRA_TEST_FEED: feed.url,
      SEMESTRA_TEST_KEY: feed.publicKey,
    },
  })
  page = await app.firstWindow()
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
    await info.attach('window', { body: await page.screenshot(), contentType: 'image/png' })
    // In the output, where CI shows them.
    for (const name of ['app.log', 'server.log']) {
      const log = join(root, 'logs', name)
      if (existsSync(log)) console.log(`--- ${name}\n${readFileSync(log, 'utf8').slice(-6000)}`)
    }
    console.log(`--- the page\n${await page.locator('body').innerText()}`)
  }
})

const settings = async (group: string) => {
  await page.evaluate((to) => {
    location.search = `?settings=account/${to}`
  }, group)
  return page.getByRole('dialog')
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
  const [about] = await Promise.all([
    app.waitForEvent('window'),
    choose('Semestra', 'About Semestra'),
  ])
  return about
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
async function update(): Promise<void> {
  const dialog = await settings('desktop')
  await dialog.getByRole('button', { name: 'Check for updates' }).click()
  await dialog.getByRole('button', { name: 'Restart' }).click({ timeout: 60_000 })
}

/** Code that cannot start. */
const breakIt = (api: string) => {
  rmSync(join(api, 'src/semestra/__pycache__'), { recursive: true })
  writeFileSync(join(api, 'src/semestra/desktop.py'), 'raise SystemExit("broken")\n')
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
    const preview = page.getByRole('dialog')
    await expect(preview.locator('canvas').first()).toBeVisible()
    const [window] = await Promise.all([
      app.waitForEvent('window'),
      preview.getByRole('button', { name: 'Open in new tab' }).click(),
    ])
    await expect(window).toHaveURL(/^app:\/\/semestra\/files\/.+\/content/)
    // Chromium's PDF viewer, an extension of its own in the page.
    await expect.poll(() => window.frames().length).toBeGreaterThan(1)
    expect(await window.evaluate(() => 'semestraDesktop' in globalThis)).toBe(false)
    await window.close()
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
    await expect(page.getByRole('dialog').getByText('Full changelog')).toBeVisible()
    await about.close()

    const general = await settings('preferences')
    await general.getByRole('radio', { name: 'Dark' }).click()
    await expect.poll(() => app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe('dark')
    await look('settings-dark')
  })

  await test.step('a backup is saved to a file', async () => {
    const saved = join(root, 'backup.zip')
    // Instead of the system's dialog.
    await app.evaluate(({ session }, path) => {
      session.defaultSession.once('will-download', (_event, item) => item.setSavePath(path))
    }, saved)
    const dialog = await settings('data')
    await dialog.getByRole('button', { name: 'Export', exact: true }).click()
    await dialog.getByRole('button', { name: 'Download' }).first().click({ timeout: 60_000 })
    await expect.poll(() => existsSync(saved)).toBe(true)
  })

  await test.step('local AI is downloaded when it is turned on', async () => {
    feed.asked.length = 0
    const dialog = await settings('ai-models')
    await dialog
      .getByRole('switch', { name: 'Search file contents and read scans on this computer' })
      .click()
    await dialog.getByRole('button', { name: 'Restart' }).click({ timeout: 400_000 })
    await expect(page.getByRole('dialog').getByText('Works offline')).toBeVisible({
      timeout: 60_000,
    })
    expect(feed.asked.map((name) => name.slice(0, 8))).toEqual(['local-ai'])
    const local = await page.evaluate(async () => {
      const answer = await (await fetch('/ai/status')).json()
      return (answer.local as { purpose: string }[]).map(({ purpose }) => purpose)
    })
    expect(local).toEqual(['ocr', 'embedding'])
  })

  await test.step('an update keeps the data and downloads only what changed', async () => {
    await feed.publish(next)
    feed.asked.length = 0
    await update()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByText(new RegExp(`^${next} ·`))).toBeVisible({ timeout: 90_000 })
    expect(feed.asked).toEqual([`app-${next}.tar.zst`])
    await page.goto(`app://semestra${term}`)
    await expect(page.getByRole('link', { name: /APS105H1/ }).first()).toBeVisible()
  })

  await test.step('a version that cannot start gives way to the one before', async () => {
    await feed.publish(broken, breakIt)
    await update()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByText(`${broken} couldn’t start here`)).toBeVisible({ timeout: 90_000 })
    await expect(dialog.getByText(new RegExp(`^${next} ·`))).toBeVisible()
  })

  await test.step('it ends when the page closes itself, and comes back where it was', async () => {
    const ended = once(app.process(), 'exit')
    await page.evaluate(() => void setTimeout(() => window.close()))
    expect(await ended).toEqual([0, null])
    await launch()
    await expect(page.getByRole('link', { name: /APS105H1/ }).first()).toBeVisible()
    expect(readdirSync(join(root, 'components')).toSorted()).toHaveLength(4)
  })

  await test.step('a page that crashed comes back', async () => {
    const crashed = page.waitForEvent('crash')
    // Playwright has no use for a page after that: the app says what its window shows.
    const inWindow = <T>(script: string) =>
      app.evaluate(
        ({ BrowserWindow }, code) =>
          BrowserWindow.getAllWindows()[0]!.webContents.executeJavaScript(code) as Promise<T>,
        script,
      )
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.webContents.forcefullyCrashRenderer(),
    )
    await crashed
    await expect
      .poll(() => inWindow<string>('document.body.innerText').catch(() => ''), { timeout: 30_000 })
      .toContain('APS105H1')
  })
})
