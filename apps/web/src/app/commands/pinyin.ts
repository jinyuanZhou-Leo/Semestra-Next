import { useEffect, useSyncExternalStore } from 'react'

/** Pinyin initials of the Chinese characters in a text: 高等数学 → gdsx; '' without any. */
export type PinyinInitials = (text: string) => string

const HAN = /\p{Script=Han}/u

let initials: PinyinInitials | undefined
let loading: Promise<PinyinInitials> | undefined
const listeners = new Set<() => void>()

/**
 * Loads the pinyin dictionary (`pinyin-pro`, ~140 KB gzip) once. It is only needed when Latin
 * letters are typed to find a Chinese name, so it is not part of any preload: the palette and
 * Sem's `@`/`/` menus start it when they open. A failed load is tried again on the next call.
 */
export function loadPinyin(): Promise<PinyinInitials> {
  loading ??= import('pinyin-pro').then(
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
 * The pinyin initials once the dictionary is in; starts loading it while `wanted`. Until then
 * Chinese names match only by their characters (M10 §5.4), and the caller renders again when it
 * arrives: pass the result to `rank`.
 */
export function usePinyinInitials(wanted = true): PinyinInitials | undefined {
  useEffect(() => {
    if (wanted) loadPinyin().catch(() => undefined)
  }, [wanted])
  return useSyncExternalStore(
    subscribe,
    () => initials,
    () => undefined,
  )
}
