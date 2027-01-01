import { expect, test } from '@playwright/test'
import { signUp, uniqueEmail } from './helpers'

// Over plain HTTP a browser has six connections to a server for all tabs together. Each tab once
// kept one for live updates: the seventh never loaded, and the others got no answers either.
test('eight tabs open at once over plain HTTP, and each gets live updates', async ({
  page,
  context,
}) => {
  await signUp(page, uniqueEmail('tabs'), 'Tabs')
  const tabs = [page]
  while (tabs.length < 8) {
    const tab = await context.newPage()
    await tab.goto('/onboarding')
    await expect(tab.getByTestId('signed-in-as')).toContainText('Tabs')
    tabs.push(tab)
  }
  // A change in the last tab reaches the first, which asks for nothing on its own.
  const refetched = page.waitForRequest((request) => request.url().endsWith('/account/me'))
  await tabs.at(-1)!.evaluate(async () => {
    const csrf = /semestra_csrf=([^;]*)/.exec(document.cookie)?.[1] ?? ''
    await fetch('/account/profile', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', 'X-Semestra-CSRF': csrf },
      body: JSON.stringify({ display_name: 'Tabs 2' }),
    })
  })
  await refetched
})
