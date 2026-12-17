import { expect, test } from 'vitest'
import { locales } from '@/paraglide/runtime'
import { builtInModules } from '../registry'
import { inLocale, isNavigable } from './groups'

const sections = builtInModules.flatMap((module) => module.settingsSections ?? [])

test('every custom settings section declares the rows search finds in it, or that it has none', () => {
  // `search` is required by the type; this also covers manifests the type cannot see through.
  const undeclared = sections
    .filter((section) => isNavigable(section) && section.namespace === undefined)
    .filter((section) => section.search === undefined)
    .map((section) => section.id)
  expect(undeclared).toEqual([])
})

test('the rows each section declares have ids that can be a link, and a name in every language', async () => {
  // A result links to `#<section>.<row>`: the part before the dot names the section.
  expect(sections.filter((section) => section.id.includes('.')).map((s) => s.id)).toEqual([])
  const problems: string[] = []
  for (const section of sections) {
    const rows = (await section.search?.()) ?? []
    const ids = rows.map((row) => row.id)
    if (new Set(ids).size !== ids.length) problems.push(`${section.id}: an id twice`)
    for (const row of rows) {
      if (!/^[\w-]+$/.test(row.id)) problems.push(`${section.id}.${row.id}: not a plain id`)
      // A message that takes values has nothing to put in them here.
      const texts = [row.label, ...(row.description ? [row.description] : [])].flatMap((text) =>
        locales.map((locale) => inLocale(text, locale)),
      )
      if (texts.some((text) => text === '' || text.includes('undefined'))) {
        problems.push(`${section.id}.${row.id}: a text without its values`)
      }
    }
  }
  expect(problems).toEqual([])
})
