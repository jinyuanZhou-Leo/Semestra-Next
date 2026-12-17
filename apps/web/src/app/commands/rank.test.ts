import { describe, expect, test } from 'vitest'
import { loadPinyin } from './pinyin'
import { couldBePinyin, hasHan, matchScore, pushRecent, rank } from './rank'

const items = [
  { key: 'a', title: 'Linear Algebra', subtitle: 'MAT223' },
  { key: 'b', title: 'Calculus I', keywords: ['MAT137'] },
  { key: 'c', title: '高等数学' },
  { key: 'd', title: 'Algorithms' },
  { key: 'e', title: 'Applied algebra' },
]

describe('palette ranking', () => {
  test('prefix beats word prefix beats substring', () => {
    expect(rank(items, 'alg', [], undefined).map((i) => i.key)).toEqual(['d', 'a', 'e'])
    expect(rank(items, 'gebra', [], undefined).map((i) => i.key)).toEqual(['a', 'e'])
  })

  test('subtitle and keywords match below the title at the same tier', () => {
    expect(rank(items, 'mat', [], undefined).map((i) => i.key)).toEqual(['a', 'b'])
    expect(matchScore(items[1]!, 'calc', undefined)).toBeGreaterThan(
      matchScore(items[1]!, 'mat137', undefined),
    )
  })

  test('Chinese titles match their pinyin initials once the dictionary is in', async () => {
    // Without it (still loading) only the characters match.
    expect(rank(items, 'gdsx', [], undefined).map((i) => i.key)).toEqual([])
    expect(rank(items, '数学', [], undefined).map((i) => i.key)).toEqual(['c'])
    const initials = await loadPinyin()
    expect(initials('高等数学')).toBe('gdsx')
    expect(rank(items, 'gdsx', [], initials).map((i) => i.key)).toEqual(['c'])
    expect(rank(items, 'sx', [], initials).map((i) => i.key)).toEqual(['c'])
  })

  test('a query of several words matches when every word does, wherever it sits', () => {
    // "algebra linear" is not a substring of the title, but both words are in it.
    expect(rank(items, 'algebra linear', [], undefined).map((i) => i.key)).toEqual(['a'])
    expect(rank(items, 'linear mat223', [], undefined).map((i) => i.key)).toEqual(['a'])
    expect(rank(items, 'linear zz', [], undefined)).toEqual([])
  })

  test('a word may match where the entry sits, but never on its own', () => {
    const theme = { key: 't', title: 'Theme', context: ['General', 'Appearance'] }
    expect(matchScore(theme, 'appearance', undefined)).toBe(0)
    expect(matchScore(theme, 'appearance theme', undefined)).toBeGreaterThan(0)
    expect(matchScore(theme, 'appearance general', undefined)).toBe(0)
    // Matching the entry itself beats matching where it sits.
    expect(matchScore(theme, 'theme', undefined)).toBeGreaterThan(
      matchScore(theme, 'appearance theme', undefined),
    )
  })

  test('the dictionary is wanted only for Chinese entries and a Latin query', () => {
    expect(hasHan(items)).toBe(true)
    expect(hasHan(items.filter((i) => i.key !== 'c'))).toBe(false)
    expect(hasHan([{ title: 'Calculus', keywords: ['微积分'] }])).toBe(true)
    expect(couldBePinyin(' GDSX ')).toBe(true)
    expect(couldBePinyin('mat137')).toBe(false)
    expect(couldBePinyin('数学')).toBe(false)
  })

  test('recently used entries come first without a query and among equals', () => {
    expect(rank(items, '', ['c', 'a'], undefined).map((i) => i.key)).toEqual([
      'c',
      'a',
      'b',
      'd',
      'e',
    ])
    expect(rank(items, 'alg', ['e'], undefined).map((i) => i.key)).toEqual(['d', 'e', 'a'])
    expect(rank([items[0]!, items[4]!], 'algebra', ['e'], undefined).map((i) => i.key)).toEqual([
      'e',
      'a',
    ])
  })

  test('recent list keeps the newest first without duplicates', () => {
    expect(pushRecent(['a', 'b', 'c'], 'b', 3)).toEqual(['b', 'a', 'c'])
    expect(pushRecent(['a', 'b', 'c'], 'd', 3)).toEqual(['d', 'a', 'b'])
  })
})
