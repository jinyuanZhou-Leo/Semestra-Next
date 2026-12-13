import type { BreakIn, Course, CourseFields, Term } from '@semestra/api-client'
import { m } from '@/paraglide/messages'
import type { CourseDraft } from '../types'

/** One course row of the wizard's table; imported rows keep their draft for the source module. */
export type DraftRow = {
  key: string
  code: string
  title: string
  /** Empty: the Program's default credits. */
  credits: string
  yearLong: boolean
  /** Once the user (or an import) set year-long, the code stops deciding it. */
  yearLongChosen?: boolean
  sourceId?: string
  draft?: CourseDraft
}

export type WizardDraft = {
  step: number
  name: string
  /** Once the user typed a name, dates stop suggesting one. */
  nameEdited: boolean
  start: string
  end: string
  breaks: BreakIn[]
  countBreakWeeks: boolean
  rows: DraftRow[]
  /** Year-long courses the user chose to continue into the new term (none by default). */
  continueIds: string[]
}

const EMPTY_DRAFT: WizardDraft = {
  step: 0,
  name: '',
  nameEdited: false,
  start: '',
  end: '',
  breaks: [],
  countBreakWeeks: false,
  rows: [],
  continueIds: [],
}

/**
 * The draft is UI state on the server (M11 §5.5), one per Program, so "Keep draft" keeps it
 * across tabs and devices; `null` once it is created or discarded (M02 §5.6).
 */
export const DRAFT_PREF = 'academics.term_wizard'

export function draftOf(stored: Partial<WizardDraft> | null): WizardDraft {
  return { ...EMPTY_DRAFT, ...stored }
}

/**
 * What is stored of the draft: imported rows of a source that can `restore` keep only which
 * import item they are (a course description alone can be 5,000 characters, UI state 16 KB).
 */
export function storableDraft(draft: WizardDraft, restorable: ReadonlySet<string>): WizardDraft {
  return {
    ...draft,
    rows: draft.rows.map((row) =>
      row.draft && row.sourceId && restorable.has(row.sourceId)
        ? {
            ...row,
            draft: { title: row.draft.title, source: row.draft.source, extras: row.draft.extras },
          }
        : row,
    ),
  }
}

/** Rows that came back from storage with only their import item, and so need `restore`. */
export const rowsToRestore = (rows: readonly DraftRow[], restorable: ReadonlySet<string>) =>
  rows.filter((row): row is DraftRow & { sourceId: string; draft: CourseDraft } =>
    Boolean(row.draft?.extras && row.sourceId && restorable.has(row.sourceId)),
  )

/**
 * The rows with what `restore` read back, by row key: the full draft, or, for an import that is
 * gone, none of what it brought (the row stays its source's, so importing it again replaces it).
 */
export function withRestored(
  rows: readonly DraftRow[],
  restored: Readonly<Record<string, CourseDraft | null>>,
): DraftRow[] {
  return rows.map((row) => {
    if (!row.draft || !(row.key in restored)) return row
    const full = restored[row.key]
    return { ...row, draft: full ?? { title: row.draft.title, source: row.draft.source } }
  })
}

/** Whether leaving would lose anything worth asking about. */
export function isDirty(draft: WizardDraft): boolean {
  return Boolean(draft.name || draft.start || draft.end || draft.breaks.length || draft.rows.length)
}

type Season = 'winter' | 'spring' | 'summer' | 'fall'

function seasonOf(month: number): Season {
  if (month === 1) return 'winter'
  if (month <= 4) return 'spring'
  if (month <= 7) return 'summer'
  return 'fall'
}

const DEFAULT_NAMES = {
  winter: m.academics_term_name_winter,
  spring: m.academics_term_name_spring,
  summer: m.academics_term_name_summer,
  fall: m.academics_term_name_fall,
}

const ZH_SEASONS: Record<Season, string> = { winter: '冬', spring: '春', summer: '夏', fall: '秋' }
const EN_WORD = /\b(fall|autumn|winter|spring|summer)\b/i
const ZH_WORD = /(秋|冬|春|夏)(?=季|学期)/
const YEAR = /(?<!\d)(?:19|20)\d{2}(?!\d)/

/** "Fall" → "Winter" in the same case as the word it replaces. */
function sameCase(word: string, original: string): string {
  if (original === original.toUpperCase()) return word.toUpperCase()
  if (original[0] === original[0]?.toUpperCase()) return word[0]!.toUpperCase() + word.slice(1)
  return word
}

/**
 * A name for a term starting on `start` (M02 §5.6), following how the user named the term before
 * it: "Fall term" → "Winter term", "Winter 2026" → "Fall 2026", "2026 秋季" → "2027 冬季" (the
 * season word swapped, a year replaced by the new one; the year added when a term already has
 * that name). Without an earlier term, or one whose
 * name has no season in it, the app's own "Fall 2026" / "2026 秋季".
 */
export function suggestTermName(
  start: string,
  previous?: Pick<Term, 'name'>,
  taken: readonly string[] = [],
): string {
  const match = /^(\d{4})-(\d{2})/.exec(start)
  if (!match) return ''
  const year = Number(match[1])
  const season = seasonOf(Number(match[2]))
  const name = previous?.name.trim() ?? ''
  const en = EN_WORD.exec(name)
  const zh = ZH_WORD.exec(name)
  if (!en && !zh) return DEFAULT_NAMES[season]({ year })
  let next = en
    ? name.replace(
        EN_WORD,
        sameCase(
          season === 'fall' && en[1]!.toLowerCase() === 'autumn' ? 'autumn' : season,
          en[1]!,
        ),
      )
    : name.replace(ZH_WORD, ZH_SEASONS[season])
  next = next.replace(YEAR, String(year))
  // "Winter term" again a year later: the year tells them apart.
  return taken.includes(next) && !YEAR.test(next) ? `${next} ${year}` : next
}

/** The term a new one starting on `start` follows: the latest that starts before it. */
export function previousTerm<T extends Pick<Term, 'start_date'>>(
  terms: readonly T[],
  start: string,
): T | undefined {
  const before = terms.filter((t) => t.start_date < start)
  const pool = before.length > 0 ? before : terms
  return pool.toSorted((a, b) => b.start_date.localeCompare(a.start_date))[0]
}

/** The first of the month after the last term ends: where a new term's calendar opens. */
export function nextTermMonth(terms: readonly Pick<Term, 'end_date'>[]): string | undefined {
  const last = terms
    .map((t) => t.end_date)
    .toSorted()
    .at(-1)
  const match = last ? /^(\d{4})-(\d{2})/.exec(last) : null
  if (!match) return undefined
  const month = Number(match[2])
  const year = Number(match[1]) + (month === 12 ? 1 : 0)
  return `${year}-${String((month % 12) + 1).padStart(2, '0')}-01`
}

/**
 * Year-long courses waiting for another term (M02 §2, §5.6): they planned more terms than they
 * have, and their last term ends before the new one starts. A short term in between (a January
 * term) does not stop them from continuing in the next one.
 */
export function continuationCandidates(
  terms: readonly Term[],
  courses: readonly Course[],
  start: string,
): Course[] {
  if (!start) return []
  const ends = new Map(terms.map((t) => [t.id, t.end_date]))
  return courses.filter((c) => {
    const end = ends.get(c.end_term_id)
    return c.term_ids.length < c.planned_terms && end !== undefined && end < start
  })
}

let counter = 0
export function newRowKey(): string {
  counter += 1
  return `row-${Date.now().toString(36)}-${counter}`
}

/** A row for a course an import source read in; it keeps the draft for the source's callback. */
export function importedRow(sourceId: string, d: CourseDraft): DraftRow {
  return {
    key: newRowKey(),
    code: d.code ?? '',
    title: d.title,
    credits: d.credits == null ? '' : String(d.credits),
    yearLong: (d.plannedTerms ?? 1) > 1,
    yearLongChosen: d.plannedTerms != null,
    sourceId,
    draft: d,
  }
}

/** What `academics.term.create` and `academics.course.create_many` get for a filled row. */
export function courseFields(row: DraftRow): CourseFields {
  return {
    code: row.code.trim() || null,
    title: row.title.trim(),
    credits: row.credits.trim() === '' ? null : Number(row.credits),
    planned_terms: row.yearLong ? 2 : 1,
    instructors: row.draft?.instructors ?? [],
    description: row.draft?.description ?? null,
  }
}

/** The rows that will be created: typed or imported, not left blank. */
export const filledRows = (rows: readonly DraftRow[]) => rows.filter((row) => !rowIsEmpty(row))

export const rowsInvalid = (rows: readonly DraftRow[]) =>
  filledRows(rows).some((row) => !row.title.trim() || creditsProblem(row.credits))

/**
 * What is wrong with the rows, by row: its code, else its position in the table (`offset` rows
 * come before them, the continuing courses). One message per kind of problem.
 */
export function rowsProblems(rows: readonly DraftRow[], offset = 0): string[] {
  const label = (row: DraftRow, index: number) =>
    row.code.trim() || m.academics_wizard_row({ n: offset + index + 1 })
  const untitled: string[] = []
  const credits: string[] = []
  rows.forEach((row, index) => {
    if (rowIsEmpty(row)) return
    if (!row.title.trim()) untitled.push(label(row, index))
    if (creditsProblem(row.credits)) credits.push(label(row, index))
  })
  return [
    ...(untitled.length > 0
      ? [m.academics_wizard_rows_untitled({ rows: untitled.join(m.common_list_separator()) })]
      : []),
    ...(credits.length > 0
      ? [m.academics_wizard_rows_credits({ rows: credits.join(m.common_list_separator()) })]
      : []),
  ]
}

export function rowIsEmpty(row: DraftRow): boolean {
  return !row.code.trim() && !row.title.trim() && !row.credits.trim()
}

/** Blank is fine (the Program's default); otherwise a number from 0 to 100. */
export function creditsProblem(text: string): boolean {
  if (text.trim() === '') return false
  const n = Number(text)
  return !(n >= 0 && n <= 100)
}
