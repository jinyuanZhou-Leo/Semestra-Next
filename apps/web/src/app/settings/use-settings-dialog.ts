import { useLocation, useRouter } from '@tanstack/react-router'
import { desktopApp } from '@/lib/desktop'
import type { SettingsLevel } from '../extensions'

/**
 * What the settings dialog shows: a level, optionally one of its groups and a section in it, and
 * the Program, term or course of that level (`scope`, its id). Without a scope the dialog uses the
 * one of the page on screen.
 */
export type SettingsTarget = {
  level: SettingsLevel
  group?: string
  section?: string
  scope?: string
  /** One entry of the section to open (a provider's edit dialog); the section clears it. */
  item?: string
}

const LEVELS: readonly string[] = ['account', 'program', 'term', 'course']
const PARAM = 'settings'
const SCOPE_PARAM = 'scope'
const ITEM_PARAM = 'item'

/** The settings' own window in the desktop app (M19 §6). */
export const SETTINGS_WINDOW = '/window/settings'

/** The Program, term and course on screen where the settings were opened. */
export type PageScope = { programId?: string; termId?: string; courseId?: string }

const PAGE_PARAMS = { programId: 'program', termId: 'term', courseId: 'course' } as const
const PAGE_KEYS = Object.keys(PAGE_PARAMS) as (keyof PageScope)[]

/** The page the settings window was opened from, out of its address. */
export function pageOfWindow(searchStr: string): PageScope {
  const search = new URLSearchParams(searchStr)
  return Object.fromEntries(
    PAGE_KEYS.map((key) => [key, search.get(PAGE_PARAMS[key]) ?? undefined]),
  )
}

function openSettingsWindow(target: SettingsTarget, page: PageScope) {
  const search = new URLSearchParams()
  for (const key of PAGE_KEYS) if (page[key]) search.set(PAGE_PARAMS[key], page[key])
  void desktopApp()?.openWindow({
    url: settingsHref({ pathname: SETTINGS_WINDOW, searchStr: search.toString() }, target),
    width: 1120,
    height: 740,
    name: 'settings',
  })
}

/** Whether an address of the settings window asks for the settings as such, not for a part of them. */
export function isSettingsAtAll(href: string): boolean {
  const { pathname, searchParams } = new URL(href, window.location.href)
  return pathname === SETTINGS_WINDOW && searchParams.get(PARAM) === 'account'
}

type Place = { pathname: string; searchStr: string }

let prefetcher: ((target: SettingsTarget) => void) | undefined

/**
 * Set by the mounted `SettingsDialog`: starts the code and data of the group `target` opens on, so
 * the dialog can show it at once (M11 §5.2). Returns a function that removes it.
 */
export function setSettingsPrefetcher(fn: (target: SettingsTarget) => void): () => void {
  prefetcher = fn
  return () => {
    if (prefetcher === fn) prefetcher = undefined
  }
}

/** `account/preferences` → the level and group; anything else means the dialog is closed. */
export function parseSettingsParam(
  value: string | null,
  scope?: string | null,
  item?: string | null,
): SettingsTarget | undefined {
  const [level, group] = (value ?? '').split('/')
  if (!level || !LEVELS.includes(level)) return undefined
  return {
    level: level as SettingsLevel,
    group: group || undefined,
    scope: (level !== 'account' && scope) || undefined,
    ...(item ? { item } : {}),
  }
}

/** The page at `place` with the dialog opened on `target`, or closed when there is none. */
export function settingsHref(place: Place, target?: SettingsTarget): string {
  const params = new URLSearchParams(place.searchStr)
  if (target) params.set(PARAM, target.group ? `${target.level}/${target.group}` : target.level)
  else params.delete(PARAM)
  if (target?.scope && target.level !== 'account') params.set(SCOPE_PARAM, target.scope)
  else params.delete(SCOPE_PARAM)
  if (target?.item) params.set(ITEM_PARAM, target.item)
  else params.delete(ITEM_PARAM)
  const query = params.toString()
  const hash = target?.section ? `#${target.section}` : ''
  return `${place.pathname}${query ? `?${query}` : ''}${hash}`
}

/**
 * The settings dialog lives in the URL (`?settings=<level>/<group>&scope=<id>&item=<id>#section`) so a link
 * opens it and Back closes it. Only opening from a closed dialog adds an entry: switching groups or
 * levels, and links inside the dialog that open other settings ("Add a provider" in AI models),
 * replace it, so one Close (or Back) always leaves the dialog instead of stepping to the
 * previous level.
 *
 * In the desktop app the settings have a window of their own instead (M19 §6), whose address says
 * the same: opening them from any other page opens that window and leaves the page as it is.
 */
export function useSettingsDialog() {
  const router = useRouter()
  const { pathname, searchStr, state } = useLocation()
  const search = new URLSearchParams(searchStr)
  const target = parseSettingsParam(
    search.get(PARAM),
    search.get(SCOPE_PARAM),
    search.get(ITEM_PARAM),
  )
  // Set on the history entry that opened the dialog, so closing goes back instead of stacking.
  const opened = (state as { settingsOpened?: boolean }).settingsOpened === true
  const place = { pathname, searchStr }

  const open = (next: SettingsTarget) => {
    prefetcher?.(next)
    if (desktopApp() && pathname !== SETTINGS_WINDOW)
      openSettingsWindow(next, (router.state.matches.at(-1)?.params ?? {}) as PageScope)
    else if (target) router.history.replace(settingsHref(place, next), { settingsOpened: opened })
    else router.history.push(settingsHref(place, next), { settingsOpened: true })
  }
  const select = (group: string, section?: string) => {
    if (!target) return
    router.history.replace(settingsHref(place, { ...target, group, section, item: undefined }), {
      settingsOpened: opened,
    })
  }
  /** The section has opened the entry the target named (or it no longer exists). */
  const clearItem = () => {
    if (!target?.item) return
    router.history.replace(settingsHref(place, { ...target, item: undefined }), {
      settingsOpened: opened,
    })
  }
  /**
   * Another level, or another Program, term or course, keeping the group when it has one; with a
   * `section`, at that section (or `<section>.<row>`, a settings search result).
   */
  const switchTo = (next: SettingsTarget) => {
    router.history.replace(settingsHref(place, next), { settingsOpened: opened })
  }
  const close = () => {
    if (opened) router.history.back()
    else router.history.replace(settingsHref(place))
  }
  /** For an entry point being hovered or focused: what it opens starts loading. */
  const prepare = (next: SettingsTarget) => prefetcher?.(next)
  return { target, open, prepare, select, switchTo, clearItem, close }
}
