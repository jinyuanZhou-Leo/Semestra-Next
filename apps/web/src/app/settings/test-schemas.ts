import type { SettingsSchemaOut } from '@semestra/api-client'
import { settingsMessages } from '@/lib/message-groups/settings.gen'
import { builtInModules } from '../registry'

// For tests of settings search: the namespaces the built-in sections read and, in place of the
// server's schemas, ones made from the namespaces' texts (`settings_<namespace>_<field>_label`,
// `..._option_<value>`), so every field with a text is a field.

const part = (value: string) => value.replaceAll(/[.-]/g, '_')

/** Every namespace a built-in section shows, standalone or inside a custom section. */
export async function sectionNamespaces(): Promise<string[]> {
  const sections = builtInModules.flatMap((module) => module.settingsSections ?? [])
  const found = await Promise.all(
    sections.map(async (section) =>
      section.namespace !== undefined
        ? [section.namespace]
        : ((await section.search?.()) ?? []).flatMap((row) =>
            row.namespace === undefined ? [] : [row.namespace],
          ),
    ),
  )
  return [...new Set(found.flat())]
}

/** The message keys of a namespace's texts, without those of a longer one (`lms` vs `lms.materials`). */
export function namespaceKeys(namespace: string, all: readonly string[]): string[] {
  const prefix = (ns: string) => `settings_${part(ns)}_`
  const longer = all.filter(
    (other) => other !== namespace && prefix(other).startsWith(prefix(namespace)),
  )
  return Object.keys(settingsMessages).filter(
    (key) =>
      key.startsWith(prefix(namespace)) && !longer.some((other) => key.startsWith(prefix(other))),
  )
}

/** A schema for each namespace, at every level: a switch per field, a choice where it has options. */
export function schemasFromTexts(namespaces: readonly string[]): SettingsSchemaOut[] {
  return namespaces.map((namespace) => {
    const keys = namespaceKeys(namespace, namespaces)
    const head = `settings_${part(namespace)}_`
    const fields = keys
      .filter((key) => key.endsWith('_label') && !key.includes('_option_'))
      .map((key) => key.slice(head.length, -'_label'.length))
    const properties = Object.fromEntries(
      fields.map((field) => {
        const options = keys
          .filter(
            (key) => key.startsWith(`${head}${field}_option_`) && !key.endsWith('_description'),
          )
          .map((key) => key.slice(`${head}${field}_option_`.length))
        return [
          field,
          options.length > 0
            ? { type: 'string', enum: options, default: options[0] }
            : { type: 'boolean', default: true },
        ]
      }),
    )
    return {
      namespace,
      levels: ['account', 'program', 'term', 'course'],
      plugin_id: null,
      agent_writable: true,
      json_schema: { type: 'object', properties },
    } satisfies SettingsSchemaOut
  })
}
