import { useEffect, useSyncExternalStore } from 'react'
import { type Matchable, couldBePinyin, hasHan } from './rank'

/** Pinyin initials of the Chinese characters in a text: 高等数学 → gdsx; '' without any. */
export type PinyinInitials = (text: string) => string

const HAN = /\p{Script=Han}/u

let initials: PinyinInitials | undefined
let loading: Promise<PinyinInitials> | undefined
let failed = false
const listeners = new Set<() => void>()

function setFailed(value: boolean) {
  if (failed === value) return
  failed = value
  for (const listener of listeners) listener()
}

/**
 * Loads the pinyin dictionary (`pinyin-pro`, ~140 KB gzip) once. It is only needed when Latin
 * letters are typed to find a Chinese name, so it loads through `usePinyinMatch` (Chinese
 * entries and a Latin query), through `usePinyinQuery` (settings search: any Latin query, its
 * index always has Chinese), and on a settled desktop page when the interface is in Chinese
 * (`CommandCenter`), where the palette's own commands are. A failed load (offline, a chunk gone
 * after a deploy) is tried again on the next call; until then `usePinyinFailed` is true, so
 * callers stop waiting for it.
 */
export function loadPinyin(): Promise<PinyinInitials> {
  if (loading) return loading
  setFailed(false)
  loading = import('pinyin-pro').then(
    ({ pinyin }) => {
      const cache = new Map<string, string>()
      const loaded: PinyinInitials = (text) => {
        let result = cache.get(text)
        if (result === undefined) {
          result = HAN.test(text)
            ? pinyin(text, { pattern: 'first', toneType: 'none', type: 'array', nonZh: 'removed' })
                .join('')
                .toLowerCase()
            : ''
          cache.set(text, result)
        }
        return result
      }
      initials = loaded
      for (const listener of listeners) listener()
      return loaded
    },
    (error: unknown) => {
      loading = undefined
      setFailed(true)
      throw error
    },
  )
  return loading
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/**
 * The pinyin initials once the dictionary is in; starts loading it while `wanted` (the entries
 * have Chinese characters, `hasHan`). Until then Chinese names match only by their characters
 * (M10 §5.4), and the caller renders again when it arrives: pass the result to `rank`.
 */
export function usePinyinInitials(wanted: boolean): PinyinInitials | undefined {
  useEffect(() => {
    if (wanted) loadPinyin().catch(() => undefined)
  }, [wanted])
  return useSyncExternalStore(
    subscribe,
    () => initials,
    () => undefined,
  )
}

/**
 * Whether the last load of the dictionary failed. Callers that wait for it (the loading state)
 * stop waiting and match Chinese names by their characters only; the next `loadPinyin`, e.g. when
 * Latin letters are typed again, retries.
 */
export function usePinyinFailed(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => failed,
    () => false,
  )
}

/**
 * The one rule for matching Latin letters against Chinese names (M10 §5.4), used by the command
 * palette, Sem's `@`/`/` menu and the settings search. The dictionary loads only when some entry
 * has Chinese characters and the query could be pinyin initials (Latin letters). `awaiting` is
 * true while such a query waits for it (and the load has not failed): the caller keeps its list
 * open with a loading row and does not act on Enter (ask or send to Sem), because the entry the
 * user means is not matchable yet. Pass an empty `query` where the query is not matched against
 * entries (a `/` command).
 */
export function usePinyinMatch(
  entries: readonly Matchable[],
  query: string,
): { initials: PinyinInitials | undefined; awaiting: boolean } {
  return usePinyinFor(hasHan(entries) && couldBePinyin(query))
}

/**
 * `usePinyinMatch` for a list known to have Chinese entries before it is built: the settings
 * index, where every label's Chinese text is among its keywords in any interface language. Only
 * the query decides, so the dictionary loads alongside the list's own sources, not after them.
 */
export function usePinyinQuery(query: string): {
  initials: PinyinInitials | undefined
  awaiting: boolean
} {
  return usePinyinFor(couldBePinyin(query))
}

function usePinyinFor(wanted: boolean): {
  initials: PinyinInitials | undefined
  awaiting: boolean
} {
  const loaded = usePinyinInitials(wanted)
  const loadFailed = usePinyinFailed()
  return { initials: loaded, awaiting: wanted && !loaded && !loadFailed }
}
