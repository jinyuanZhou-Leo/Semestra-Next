// The hero's LMS piece, once lms.mjs has connected the stand-in Canvas: the sync panel's header and
// the first assignment posted since. Runs after every other shot, since the sync status line shows
// up in the sidebar of every page once Canvas is connected.
import { readFileSync } from 'node:fs'
import { OUT, WEB, NOW, launch, part } from './env.mjs'

const ids = JSON.parse(readFileSync(OUT + '/ids.json', 'utf8'))
const [scheme = 'light', locale = 'en-US'] = process.argv.slice(2)
const tag = `${scheme}-${locale}`
const b = await launch()
const ctx = await b.newContext({
  viewport: { width: 1440, height: 1200 },
  deviceScaleFactor: 2,
  colorScheme: scheme,
  locale,
  storageState: OUT + '/state.json',
  timezoneId: 'America/Toronto',
})
const p = await ctx.newPage()
await p.clock.setFixedTime(NOW)
await p.goto(`${WEB}/p/${ids.prog}/c/${ids.courses.ECE244H1}/canvas`)
await p.waitForLoadState('networkidle')
await p.waitForTimeout(1500)
// The sync panel, opened from its status line in the sidebar: what changed on Canvas, waiting for a
// decision.
await p
  .locator('[data-sidebar=menu-button]', { hasText: /^Canvas/ })
  .first()
  .click()
await p.waitForTimeout(1500)
const panel = p.locator('[data-slot=popover-content]').first()
const first = panel.getByRole('button', { name: /^(Import|导入)$/ }).first()
const head = await panel.boundingBox()
const item = await first.boundingBox()
await part(p, `lmsnew-${tag}`, { ...head, height: item.y + item.height + 14 - head.y }, { pad: 0 })
console.log('lms parts', tag)
await b.close()
