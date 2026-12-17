import { useEffect, useSyncExternalStore } from 'react'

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
 * letters are typed to find a Chinese name, so it loads when the palette or Sem's `@`/`/` menus
 * open with Chinese entries (`hasHan`), and on a settled desktop page when the interface is in
 * Chinese (`CommandCenter`), where the palette's own commands are. A failed load (offline, a
 * chunk gone after a deploy) is tried again on the next call; until then `usePinyinFailed` is
 * true, so the palette stops waiting for it.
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
 * Whether the last load of the dictionary failed. Callers that wait for it (the palette's loading
 * state) stop waiting and match Chinese names by their characters only; the next `loadPinyin`,
 * e.g. when the palette opens again, retries.
 */
export function usePinyinFailed(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => failed,
    () => false,
  )
}
