import { expect, test } from '@playwright/test'

// The boot screen (index.html) alone: no script of the app runs, only theme-init.js.
test("the boot screen's rail in the app's window starts below one top row", async ({ page }) => {
  await page.route(
    (url) => !url.pathname.endsWith('/theme-init.js'),
    (route) => (route.request().resourceType() === 'script' ? route.abort() : route.fallback()),
  )
  await page.addInitScript(() => {
    localStorage.setItem('semestra.sidebar-collapsed', 'true')
    Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' })
    window.semestraDesktop = {} as typeof window.semestraDesktop
  })
  await page.goto('/', { waitUntil: 'domcontentloaded' })

  const drawn = await page.evaluate(() => {
    const side = document.querySelector('#boot .side')!
    const top = getComputedStyle(side, '::before')
    const switcher = side.querySelector('.head')!.getBoundingClientRect()
    return {
      height: top.height,
      background: top.backgroundColor,
      page: getComputedStyle(document.querySelector('#boot')!).backgroundColor,
      line: top.borderBottomWidth,
      switcher: switcher.top + switcher.height / 2,
    }
  })
  // The sidebar's grey and its border don't reach up under the window's buttons.
  expect(drawn.height).toBe('56px')
  expect(drawn.background).toBe(drawn.page)
  expect(drawn.line).toBe('1px')
  // Where the loaded shell has it.
  expect(drawn.switcher).toBe(80)
})

test("the app's window keeps links in place and ignores a passing place of its buttons", async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.clear()
  })
  await page.goto('/login')
  const seen = await page.evaluate(async () => {
    const root = document.documentElement
    root.setAttribute('data-desktop-app', '')
    root.setAttribute('data-app-window', 'mac')
    const link = document.body.appendChild(document.createElement('a'))
    link.href = '/login'
    const held = () => getComputedStyle(root).getPropertyValue('--titlebar-x')
    // The page's own transitions, among them the wait before a new place is taken over.
    const settle = async () => {
      held()
      await Promise.all(root.getAnimations().map((animation) => animation.finished))
    }
    root.style.setProperty('--titlebar-x', '96px')
    await settle()
    // What a step of a resize on macOS does: another place, for one frame.
    root.style.setProperty('--titlebar-x', '87px')
    const passing = held()
    await settle()
    return {
      drag: getComputedStyle(link).getPropertyValue('-webkit-user-drag'),
      passing,
      after: held(),
    }
  })
  expect(seen).toEqual({ drag: 'none', passing: '96px', after: '87px' })
})
