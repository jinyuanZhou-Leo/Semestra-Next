import type { PinyinInitials } from './pinyin'

/** What the palette (and settings search) matches a query against. */
export type Matchable = {
  title: string
  subtitle?: string
  keywords?: readonly string[]
  /**
   * Where the entry sits ("General · Appearance"): one word of a query of several may match here
   * ("appearance theme"), but it never matches on its own, or every entry of a place would.
   */
  context?: readonly string[]
}

const PREFIX = 4
const WORD_PREFIX = 3
const SUBSTRING = 2
const PINYIN = 1

const WORD_BREAK = /[\s\-_/·.,:;()（）【】[\]|]+/
/** A query that can be pinyin initials. */
const LATIN = /^[a-z]+$/
const HAN = /\p{Script=Han}/u

/**
 * Whether any entry has Chinese characters, i.e. whether pinyin initials can match anything: the
 * dictionary (`usePinyinMatch`) is only loaded then. Settings search does not ask: every entry of
 * its index has Chinese keywords, so `usePinyinQuery` goes by the query alone.
 */
export function hasHan(items: readonly Matchable[]): boolean {
  return items.some((item) =>
    [item.title, item.subtitle, ...(item.keywords ?? [])].some((text) => !!text && HAN.test(text)),
  )
}

/** Whether a query could match by pinyin initials, so a list waits for the dictionary. */
export function couldBePinyin(rawQuery: string): boolean {
  return LATIN.test(rawQuery.trim().toLowerCase())
}

function tier(text: string, query: string, initials: PinyinInitials | undefined): number {
  const lower = text.toLowerCase()
  if (lower.startsWith(query)) return PREFIX
  if (lower.split(WORD_BREAK).some((word) => word.startsWith(query))) return WORD_PREFIX
  if (lower.includes(query)) return SUBSTRING
  if (initials && LATIN.test(query) && initials(text).includes(query)) return PINYIN
  return 0
}

/** How well one word (or the whole query) matches the entry's own texts; 0 when it does not. */
function ownScore(item: Matchable, query: string, initials: PinyinInitials | undefined): number {
  let best = tier(item.title, query, initials) * 10
  for (const other of [item.subtitle, ...(item.keywords ?? [])]) {
    if (other) best = Math.max(best, tier(other, query, initials) * 10 - 5)
  }
  return Math.max(best, 0)
}

/**
 * How well an entry matches (M10 §5.4): prefix > word prefix > substring > pinyin initials (once
 * `usePinyinMatch` has the dictionary; `undefined` until then, passed explicitly so a caller
 * cannot forget it). The title counts more than the subtitle and keywords at the same tier; 0
 * means no match. A query of several words also matches when every word matches somewhere (the
 * entry's `context` too, as long as one word matches the entry itself), scored by its weakest
 * word.
 */
export function matchScore(
  item: Matchable,
  rawQuery: string,
  initials: PinyinInitials | undefined,
): number {
  const query = rawQuery.trim().toLowerCase()
  if (!query) return 1
  const whole = ownScore(item, query, initials)
  const words = query.split(/\s+/)
  if (words.length < 2) return whole
  let weakest = Number.POSITIVE_INFINITY
  let ownWord = false
  for (const word of words) {
    const own = ownScore(item, word, initials)
    ownWord ||= own > 0
    let score = own
    for (const text of item.context ?? []) {
      const at = tier(text, word, initials)
      if (at > 0) score = Math.max(score, at * 10 - 8)
    }
    weakest = Math.min(weakest, score)
  }
  return Math.max(whole, ownWord ? weakest : 0)
}

/**
 * Filters and orders entries for a query. Without a query: recently used first (most recent
 * first), then the given order. With one: by match score, recently used first among equals.
 */
export function rank<T extends Matchable & { key: string }>(
  items: readonly T[],
  query: string,
  recent: readonly string[],
  initials: PinyinInitials | undefined,
): T[] {
  const recency = new Map(recent.map((key, index) => [key, index]))
  const byRecency = (key: string) => recency.get(key) ?? Number.POSITIVE_INFINITY
  return items
    .map((item, index) => ({ item, index, score: matchScore(item, query, initials) }))
    .filter((entry) => entry.score > 0)
    .sort(
      (a, b) =>
        b.score - a.score || byRecency(a.item.key) - byRecency(b.item.key) || a.index - b.index,
    )
    .map((entry) => entry.item)
}

/** Remembers a used entry: newest first, without duplicates, at most `limit`. */
export function pushRecent(recent: readonly string[], key: string, limit = 20): string[] {
  return [key, ...recent.filter((k) => k !== key)].slice(0, limit)
}
