import { expect, test } from 'vitest'
import { settingsMessages } from '@/lib/message-groups/settings.gen'
import { locales } from '@/paraglide/runtime'
import { builtInModules } from '../registry'
import { inLocale, isNavigable } from './groups'
import { buildIndex, searchRuns } from './search'
import { namespaceKeys, schemasFromTexts, sectionNamespaces } from './test-schemas'

const sections = builtInModules.flatMap((module) => module.settingsSections ?? [])

type Localized = (params?: unknown, options?: { locale?: string }) => string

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
    const rows = ((await section.search?.()) ?? []).flatMap((row) =>
      row.namespace === undefined ? [row] : [],
    )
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

test('the texts of every namespace form search reads get the values they take', async () => {
  // A namespace section passes none; a form a custom section declares passes its `params`.
  const namespaces = await sectionNamespaces()
  const uses: { namespace: string; params?: Readonly<Record<string, string>>; where: string }[] = []
  for (const section of sections) {
    if (section.namespace !== undefined)
      uses.push({ namespace: section.namespace, where: section.id })
    for (const row of (await section.search?.()) ?? []) {
      if (row.namespace !== undefined) {
        uses.push({ namespace: row.namespace, params: row.params, where: section.id })
      }
    }
  }
  const problems = uses.flatMap(({ namespace, params, where }) =>
    namespaceKeys(namespace, namespaces).flatMap((key) =>
      locales
        .map((locale) =>
          (settingsMessages[key as keyof typeof settingsMessages] as Localized)(params, { locale }),
        )
        .filter((text) => text.includes('undefined'))
        .map(() => `${where}: ${key}`),
    ),
  )
  expect([...new Set(problems)]).toEqual([])
})

test('every entry of the index has its own key, at every level', async () => {
  // The results are keyed by it: a group and a section with one id (`ai-usage`) once shared a
  // key, and the list kept a result of an earlier query.
  const rows = new Map(
    await Promise.all(sections.map(async (s) => [s.id, (await s.search?.()) ?? []] as const)),
  )
  const schemas = schemasFromTexts(await sectionNamespaces())
  const runs = searchRuns(sections, { program: 'P', term: 'T', course: 'C' })
  const keys = buildIndex(runs, { rows, schemas, hidden: new Set() }).map((entry) => entry.key)
  expect(keys.filter((key, at) => keys.indexOf(key) !== at)).toEqual([])
})
