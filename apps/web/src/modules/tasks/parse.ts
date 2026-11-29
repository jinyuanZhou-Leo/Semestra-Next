import type { Course } from '@semestra/api-client'
import type { ReadDate } from './dates'
import type { Repeat, Weekday } from './repeat'
import type { Priority } from './types'

/** Words of a new task's title read as one of its properties (M05 §5.1). */
export type Token = { index: number; text: string } & (
  | { kind: 'date'; due_date: string; due_time: string | null }
  | { kind: 'priority'; priority: Priority }
  | { kind: 'course'; course_id: string }
  | { kind: 'repeat'; repeat: Repeat }
)

export type TokenKind = Token['kind']

// As in Apple Reminders: one mark is low, two medium, three high.
const MARKS: Record<number, Priority> = { 1: 'low', 2: 'medium', 3: 'high' }
// Chinese puts no space before them, so two or three right after a character count too; one
// would read every "太好了！" as low priority.
const MARK = /(?<=^|\s)[!！]{1,3}(?=\s|$)|(?<=\p{Script=Han})[!！]{2,3}(?=\s|$)/gu
// A course code as typed: letters then digits, maybe a space between and a suffix ("APS105H1",
// "aps 105"), not inside a longer word. Chinese may follow it directly ("APS105作业").
const CODE = /(?<![A-Za-z0-9])[A-Za-z]{2,}\s?\d{2,}[A-Za-z0-9]*(?![A-Za-z0-9])/g

const key = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

/**
 * The course a word names: its whole code, or the start of exactly one course's code, so
 * "MAT135" names nothing when there are MAT135H1 and MAT135H5.
 */
function courseFor(word: string, courses: readonly Course[]): Course | undefined {
  const typed = key(word)
  const exact = courses.find((c) => c.code && key(c.code) === typed)
  if (exact) return exact
  const started = courses.filter((c) => c.code && key(c.code).startsWith(typed))
  return started.length === 1 ? started[0] : undefined
}

const ZH_DAYS: Record<string, Weekday> = {
  一: 'mo',
  二: 'tu',
  三: 'we',
  四: 'th',
  五: 'fr',
  六: 'sa',
  日: 'su',
  天: 'su',
}
const EN_DAYS: Record<string, Weekday> = {
  mon: 'mo',
  tue: 'tu',
  wed: 'we',
  thu: 'th',
  fri: 'fr',
  sat: 'sa',
  sun: 'su',
}
const ZH_DAY = '(?:周|星期|礼拜)?[一二三四五六日天]'
const EN_DAY = '(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?'
const UNITS: Record<string, Repeat['frequency']> = {
  天: 'daily',
  日: 'daily',
  周: 'weekly',
  星期: 'weekly',
  个月: 'monthly',
  月: 'monthly',
  年: 'yearly',
  day: 'daily',
  week: 'weekly',
  month: 'monthly',
  year: 'yearly',
}
// Only phrases that say "every": "weekly quiz" or "工作日打卡" is a title, not a repeat.
const REPEATS: readonly [RegExp, (match: RegExpExecArray) => Repeat][] = [
  [
    new RegExp(`每(?:个)?(?:周|星期|礼拜)([一二三四五六日天](?:[、,，和及]${ZH_DAY})*)`, 'u'),
    (found) => weekly([...found[1]!].flatMap((c) => ZH_DAYS[c] ?? [])),
  ],
  [/每(?:隔)?(?:两|2)(?:个)?(?:周|星期)|隔周/u, () => ({ ...every('weekly'), interval: 2 })],
  [
    /每(?:隔)?\s?([1-9]\d?)\s?(天|日|周|星期|个月|年)/u,
    (found) => ({ ...every(UNITS[found[2]!]!), interval: Number(found[1]) }),
  ],
  [/每(?:个)?工作日/u, () => weekly(['mo', 'tu', 'we', 'th', 'fr'])],
  [/每(?:一)?(?:天|日)/u, () => every('daily')],
  [/每(?:个)?(?:周|星期|礼拜)/u, () => every('weekly')],
  [/每(?:个)?月/u, () => every('monthly')],
  [/每年/u, () => every('yearly')],
  [
    new RegExp(`\\bevery\\s+(${EN_DAY}(?:\\s*(?:,|and|&)\\s*${EN_DAY})*)\\b`, 'i'),
    (found) =>
      weekly(
        [...found[1]!.toLowerCase().matchAll(/[a-z]{3}/g)].flatMap((d) => EN_DAYS[d[0]] ?? []),
      ),
  ],
  [
    /\bevery\s+(?:other|2(?:nd)?)\s+weeks?\b|\bbiweekly\b/i,
    () => ({ ...every('weekly'), interval: 2 }),
  ],
  [
    /\bevery\s+([1-9]\d?)\s+(day|week|month|year)s?\b/i,
    (found) => ({ ...every(UNITS[found[2]!.toLowerCase()]!), interval: Number(found[1]) }),
  ],
  [/\bevery\s+weekday\b/i, () => weekly(['mo', 'tu', 'we', 'th', 'fr'])],
  [/\bevery\s+(day|week|month|year)\b/i, (found) => every(UNITS[found[1]!.toLowerCase()]!)],
]

function every(frequency: Repeat['frequency']): Repeat {
  return { frequency, interval: 1, weekdays: [], until: null }
}

function weekly(days: Weekday[]): Repeat {
  return { ...every('weekly'), weekdays: [...new Set(days)] }
}

/** The first "every …" phrase in the title. */
function readRepeat(text: string): Token | undefined {
  let first: Token | undefined
  for (const [pattern, toRepeat] of REPEATS) {
    const found = pattern.exec(text)
    if (found && (!first || found.index < first.index)) {
      first = { kind: 'repeat', index: found.index, text: found[0], repeat: toRepeat(found) }
    }
  }
  return first
}

function overlaps(a: Pick<Token, 'index' | 'text'>, b: Pick<Token, 'index' | 'text'>) {
  return a.index < b.index + b.text.length && b.index < a.index + a.text.length
}

/**
 * A date read across a repeat ("every Fri 5pm", "每周五下午5点"): the words past the repeat, when
 * they give the time; the day is the repeat's. Null when they add nothing.
 */
function outside(date: ReadDate, repeat: Token): ReadDate | null {
  if (date.due_time === null) return null
  const start = repeat.index - date.index
  const end = start + repeat.text.length
  const [before, after] = [date.text.slice(0, Math.max(start, 0)), date.text.slice(end)]
  const rest = after.trim() ? after : before
  if (!rest.trim()) return null
  const offset = rest === after ? Math.max(end, 0) : 0
  const lead = rest.length - rest.trimStart().length
  return { ...date, index: date.index + offset + lead, text: rest.trim() }
}

/**
 * Reads a new task's title like "Fri 5pm APS105 lab report !!!" or "每周五 读第 3 章": the last
 * `!`/`!!`/`!!!`, the first course code of `courses`, the first "every …" phrase, and the first
 * date clear of those (by `readDates`, once it has loaded). A title that would be left empty keeps its words.
 */
export function readTitle(
  text: string,
  {
    courses,
    readDates,
  }: {
    /** The courses to look for; none when the course is fixed (a course's page). */
    courses: readonly Course[]
    readDates: ((text: string) => ReadDate[]) | null
  },
): Token[] {
  if (!text.trim()) return []
  const tokens: Token[] = []
  const mark = [...text.matchAll(MARK)].at(-1)
  if (mark) {
    tokens.push({
      kind: 'priority',
      index: mark.index,
      text: mark[0],
      priority: MARKS[mark[0].length]!,
    })
  }
  for (const found of text.matchAll(CODE)) {
    const course = courseFor(found[0], courses)
    if (!course) continue
    tokens.push({ kind: 'course', index: found.index, text: found[0], course_id: course.id })
    break
  }
  const repeat = readRepeat(text)
  if (repeat && !tokens.some((t) => overlaps(t, repeat))) tokens.push(repeat)
  const date = readDates?.(text)
    .map((d) => (repeat && overlaps(d, repeat) ? outside(d, repeat) : d))
    .find((d) => d !== null && !tokens.some((t) => overlaps(t, d)))
  if (date) tokens.push({ kind: 'date', ...date })
  // "tomorrow" alone, or "!!" alone, stays the title.
  if (!stripTokens(text, tokens)) return []
  return tokens.toSorted((a, b) => a.index - b.index)
}

// Chinese and Japanese are written without spaces, so taking words out of "明天交作业" leaves none.
const UNSPACED = /[\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{P}]/u

/** The title without the given words, spaces tidied. */
export function stripTokens(text: string, tokens: readonly Pick<Token, 'index' | 'text'>[]) {
  let out = text
  for (const t of tokens.toSorted((a, b) => b.index - a.index)) {
    const before = out.slice(0, t.index)
    const after = out.slice(t.index + t.text.length)
    const joined = UNSPACED.test(before.at(-1) ?? ' ') || UNSPACED.test(after[0] ?? ' ')
    out = `${before}${joined ? '' : ' '}${after}`
  }
  return out.replace(/\s+/g, ' ').trim()
}
