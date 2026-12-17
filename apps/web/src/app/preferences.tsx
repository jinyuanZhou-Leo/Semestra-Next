import type { Preferences } from '@semestra/api-client'
import {
  settingsPreferenceGetOptions,
  settingsPreferenceGetQueryKey,
  settingsPreferenceUpdateMutation,
} from '@semestra/api-client/react-query'
import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect } from 'react'
import { toastError } from '@/lib/errors'
import { getFormatPreferences, setFormatPreferences } from '@/lib/format-preferences'
import { markUpToDate, requestIdOf, withRequestId } from './own-requests'
import { clearLocaleChosen, useLocale, wasLocaleChosenSignedOut } from './locale'
import { type Theme, useTheme } from './theme'

export const PREFERENCES_STALE = 5 * 60_000

/** The signed-in user's preferences (M11 §2); undefined while loading. */
export function usePreferences() {
  return useQuery({ ...settingsPreferenceGetOptions(), staleTime: PREFERENCES_STALE })
}

/**
 * Waits for the preferences and applies the clock format and week start, for the signed-in
 * layout's loader: pages then render with them the first time, instead of rendering with the
 * defaults and re-mounting when `PreferencesSync` applies them (a page shown from kept reads would
 * lose its running requests). The session check waits as long anyway, and kept preferences answer
 * at once. A failed read leaves it to `PreferencesSync`.
 */
export async function applyFormatPreferences(queryClient: QueryClient): Promise<void> {
  try {
    const data = await queryClient.ensureQueryData({
      ...settingsPreferenceGetOptions(),
      staleTime: PREFERENCES_STALE,
    })
    setFormatPreferences({ timeFormat: data.time_format, weekStart: data.week_start })
  } catch {
    // The layout shows the error of its own reads; the defaults stand until then.
  }
}

/** The preferences a patch may change; `locale` and `active_program_id` also accept null. */
export type PreferencePatch = Partial<Omit<Preferences, 'updated_at'>>

const MUTATION_KEY = ['settings', 'preferences', 'update']

/**
 * Returns `update(patch)`: applies the change to the cached preferences at once (so everything
 * that reads them follows immediately) and saves it; a failure restores the server's state.
 */
export function useUpdatePreferences() {
  const queryClient = useQueryClient()
  const queryKey = settingsPreferenceGetQueryKey()
  const { mutate } = useMutation({
    ...withRequestId(settingsPreferenceUpdateMutation()),
    mutationKey: MUTATION_KEY,
    onError: toastError,
    // The cache already shows the change (written before it was sent): its event fetches nothing.
    onSuccess: (_data, variables) =>
      markUpToDate(queryClient, requestIdOf(variables), { queryKey, exact: true }),
    // Refetch only after the last in-flight change: an earlier response must not overwrite
    // a later optimistic value.
    onSettled: () => {
      if (queryClient.isMutating({ mutationKey: MUTATION_KEY }) === 1) {
        void queryClient.invalidateQueries({ queryKey })
      }
    },
  })
  return useCallback(
    (patch: PreferencePatch) => {
      queryClient.setQueryData<Preferences>(queryKey, (current) =>
        current ? { ...current, ...patch } : current,
      )
      mutate({ body: patch })
    },
    [queryClient, queryKey, mutate],
  )
}

/**
 * Returns `setTheme(theme)`: switches the theme at once and saves it as the account preference.
 * Every place that changes the theme (Settings → Appearance, the account menu, the command
 * palette) goes through it, so they all show the same choice.
 */
export function useSetTheme() {
  const { setTheme } = useTheme()
  const update = useUpdatePreferences()
  return (theme: Theme) => {
    setTheme(theme)
    update({ theme })
  }
}

/**
 * Applies the stored preferences to the running app (theme, accent, motion, language, clock
 * format, week start). Mounted once inside the signed-in layout.
 */
export function PreferencesSync() {
  const { data } = usePreferences()
  const { setAppearance } = useTheme()
  const { locale: current, changeLocale, refreshFormats } = useLocale()
  const update = useUpdatePreferences()

  const theme = data?.theme
  const accent = data?.accent
  const reduceMotion = data?.reduce_motion
  useEffect(() => {
    if (theme && accent && reduceMotion) setAppearance({ theme, accent, reduceMotion })
  }, [theme, accent, reduceMotion, setAppearance])

  const loaded = data !== undefined
  const locale = data?.locale ?? null
  useEffect(() => {
    if (!loaded) return
    if (locale === null && wasLocaleChosenSignedOut()) {
      // A language picked on the sign-in page becomes the account's language.
      clearLocaleChosen()
      update({ locale: current })
      return
    }
    clearLocaleChosen()
    changeLocale(locale)
  }, [loaded, locale, current, changeLocale, update])

  const timeFormat = data?.time_format
  const weekStart = data?.week_start
  useEffect(() => {
    if (timeFormat === undefined || weekStart === undefined) return
    const known = getFormatPreferences()
    if (known.timeFormat === timeFormat && known.weekStart === weekStart) return
    // Formatted dates are computed while rendering: re-render everything with the new format.
    setFormatPreferences({ timeFormat, weekStart })
    refreshFormats()
  }, [timeFormat, weekStart, refreshFormats])

  return null
}
