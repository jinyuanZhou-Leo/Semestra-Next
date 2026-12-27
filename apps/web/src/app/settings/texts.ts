import { settingsMessages as messages } from '@/lib/message-groups/settings.gen'
import type { Locale } from '@/paraglide/runtime'

// Message keys are identifiers: dots and dashes (`plugin.pomodoro`, `zh-CN`) become underscores.
const part = (value: unknown) => String(value).replaceAll(/[.-]/g, '_')

/** Values a namespace's texts take, such as the platform a setting is about (`{provider}`). */
export type TextParams = Readonly<Record<string, string>>

type Localized = (params?: TextParams, options?: { locale?: Locale }) => string

/** The text of `key` in the interface's language, or in `locale` (settings search reads both). */
const lookup = (key: string, params?: TextParams, locale?: Locale) =>
  (messages[key] as Localized | undefined)?.(params, locale ? { locale } : undefined)

/** `settings_<namespace>_<field>_label` (falls back to the field name so a gap is visible, not fatal). */
export function fieldLabel(namespace: string, field: string, locale?: Locale): string {
  return lookup(`settings_${part(namespace)}_${field}_label`, undefined, locale) ?? field
}

/** The name of a row: the field's label, or that of the range it starts (`FieldOverrides.ranges`). */
export function rowLabel(
  namespace: string,
  field: { key: string; end?: unknown },
  locale?: Locale,
): string {
  const range = field.end
    ? lookup(`settings_${part(namespace)}_${field.key}_range`, undefined, locale)
    : undefined
  return range ?? fieldLabel(namespace, field.key, locale)
}

export function fieldDescription(
  namespace: string,
  field: string,
  params?: TextParams,
  locale?: Locale,
): string | undefined {
  return lookup(`settings_${part(namespace)}_${field}_description`, params, locale)
}

/** `settings_<namespace>_<field>_option_<value>` for select and segmented choices. */
export function optionLabel(
  namespace: string,
  field: string,
  value: unknown,
  params?: TextParams,
  locale?: Locale,
): string {
  return (
    lookup(`settings_${part(namespace)}_${field}_option_${part(value)}`, params, locale) ??
    String(value)
  )
}

/** `settings_<namespace>_<field>_option_<value>_description`: one line on what a choice does. */
export function optionHint(
  namespace: string,
  field: string,
  value: unknown,
  params?: TextParams,
): string | undefined {
  return lookup(`settings_${part(namespace)}_${field}_option_${part(value)}_description`, params)
}
