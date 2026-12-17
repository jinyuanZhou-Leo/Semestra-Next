/**
 * The clock format and first day of the week the formatting helpers (`lib/format.ts`) follow: the
 * user's preferences (M11). Kept apart from the helpers so that the signed-in layout's loader,
 * which sets them, does not bring the helpers' date code to the sign-in page.
 */

export type FormatPreferences = {
  timeFormat: 'auto' | '12h' | '24h'
  /** 1 = Monday, 7 = Sunday (the account's, M11 §2); null until the preferences have loaded. */
  weekStart: 1 | 7 | null
}

let preferences: FormatPreferences = { timeFormat: 'auto', weekStart: null }

export function getFormatPreferences(): FormatPreferences {
  return preferences
}

/** Set by `PreferencesSync` once the user's preferences are known. */
export function setFormatPreferences(next: FormatPreferences) {
  preferences = next
}
