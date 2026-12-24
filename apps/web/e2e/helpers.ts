import { readFileSync } from 'node:fs'
import { expect, type Page } from '@playwright/test'

/** The newest sign-in code sent to `email` (playwright.config.ts sets E2E_OUTBOX). */
function latestCode(email: string): string {
  let lines: string[]
  try {
    lines = readFileSync(process.env.E2E_OUTBOX!, 'utf8').trim().split('\n')
  } catch {
    return '' // not written yet
  }
  for (const line of lines.reverse()) {
    const mail = JSON.parse(line) as { to: string; text: string }
    if (mail.to === email) return /\b(\d{6})\b/.exec(mail.text)![1]!
  }
  return ''
}

export function uniqueEmail(name: string): string {
  return `e2e-${name}-${Date.now()}@example.com`
}

/** Signs up with an email code; a new account lands on onboarding. */
export async function signUp(page: Page, email: string, name: string) {
  await page.goto('/login')
  await page.getByLabel('Email').fill(email)
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(page.getByText(/A 6-digit code was sent/)).toBeVisible()
  await expect.poll(() => latestCode(email)).toMatch(/^\d{6}$/)
  await page.keyboard.type(latestCode(email))
  await page.getByLabel('Name').fill(name)
  await page.getByRole('button', { name: 'Create account' }).click()
  await expect(page.getByTestId('signed-in-as')).toContainText(name)
  await expect(page).toHaveURL(/\/onboarding/)
}

/** Every step of the tour to its end: each card has to be wholly on screen to be read. */
export async function takeTour(page: Page) {
  const card = page.getByRole('dialog')
  for (let step = 1; ; step++) {
    await expect(card.getByText(new RegExp(`^${step} of `))).toBeInViewport({ ratio: 1 })
    await expect(card).toBeInViewport({ ratio: 1 })
    const done = card.getByRole('button', { name: 'Done' })
    if (await done.isVisible()) return done.click()
    await card.getByRole('button', { name: 'Next' }).click()
  }
}

/**
 * Goes through onboarding: a Program, a term running today and one course; the AI, learning
 * platform and notifications steps are skipped. Returns the term's path, once the tour is over.
 */
export async function onboard(
  page: Page,
  course = { code: 'APS105H1', title: 'Computer Fundamentals' },
) {
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
  // School first: the desktop app's first step has a "Name" too, and stays until that is saved.
  await page.getByLabel('School').fill('University of Toronto')
  await page.getByLabel('Name').fill('Computer Engineering')
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
  // AI and the learning platform come before the term, so its wizard can use them.
  await expect(page.getByRole('heading', { name: 'Connect AI' })).toBeVisible()
  await page.getByRole('button', { name: 'Skip' }).click()
  await expect(page.getByRole('heading', { name: 'Connect an LMS' })).toBeVisible()
  await page.getByRole('button', { name: 'Skip' }).click()

  // The 1st of this month to the 15th of the next: the calendar opens on this month and shows
  // the next, and neither number can be one of the other month's days shown around the grid.
  await page.getByRole('button', { name: 'Dates' }).click()
  const months = page.getByRole('grid')
  await months
    .nth(0)
    .getByRole('button', { name: /\b1st\b/ })
    .first()
    .click()
  await months
    .nth(1)
    .getByRole('button', { name: /\b15th\b/ })
    .click()
  await page.keyboard.press('Escape')
  await page.getByLabel('Name').fill('This term')
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
  await page.getByRole('button', { name: 'Add course' }).click()
  await page.getByLabel('Code, row 1').fill(course.code)
  await page.getByLabel('Title, row 1').fill(course.title)
  await page.getByRole('button', { name: 'Create term' }).click()
  // Chromium supports Web Push, so the notifications step is offered too. Where the browser has
  // already decided (headless Chromium blocks notifications) it offers Continue instead of Skip.
  await expect(page.getByRole('heading', { name: 'Turn on notifications' })).toBeVisible()
  await page.getByRole('button', { name: /^(Skip|Continue)$/ }).click()

  await page.getByRole('button', { name: 'Go to my term' }).click()
  await expect(page).toHaveURL(/\/p\/[^/]+\/t\/[^/]+$/)
  await takeTour(page)
  return new URL(page.url()).pathname
}
