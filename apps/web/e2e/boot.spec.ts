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
  expect(drawn.height).toBe('48px')
  expect(drawn.background).toBe(drawn.page)
  expect(drawn.line).toBe('1px')
  // Where the loaded shell has it.
  expect(drawn.switcher).toBe(72)
})
