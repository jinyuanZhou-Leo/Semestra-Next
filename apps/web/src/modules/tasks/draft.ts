import type { Course, TaskUpdateInputBody } from '@semestra/api-client'
import { useEffect, useState } from 'react'
import { isoDay } from '@/lib/day'
import { getLocale } from '@/paraglide/runtime'
import { wallNow } from '@/modules/schedule/time'
import { firstDue } from './repeat'
import type { ChipValues } from './components/TaskChips'
import { readTitle, stripTokens, type Token, type TokenKind } from './parse'

type Dates = typeof import('./dates')

let dates: Dates | null = null
let loading: Promise<Dates | null> | null = null

/** Null when it could not be loaded; asked again then, the load is tried again. */
function loadDates(): Promise<Dates | null> {
  loading ??= import('./dates').catch(() => {
    loading = null
    return null
  })
  return loading
}

/** The date reader, loaded the first time a new task is being typed. */
function useDates(enabled: boolean): Dates | null {
  const [loaded, setLoaded] = useState(dates)
  useEffect(() => {
    if (loaded || !enabled) return
    let live = true
    void loadDates().then((module) => {
      if (!module) return
      dates = module
      if (live) setLoaded(module)
    })
    return () => {
      live = false
    }
  }, [loaded, enabled])
  return loaded
}

/**
 * A new task being typed (M05 §5.1): its title, and its chips with what the title says on top.
 * Words read as a date, a priority or a course set those chips and are left out of the saved
 * title. Pressing such a word keeps it as text; picking a chip by hand wins over the title.
 */
export function useNewTaskDraft(
  initial: ChipValues,
  {
    courses,
    timezone,
    readCourse,
    enabled,
  }: {
    courses: readonly Course[]
    timezone: string
    readCourse: boolean
    /** The `smart_parsing` setting: off, the title is only a title. */
    enabled: boolean
  },
) {
  const [title, setTitle] = useState('')
  const [values, setValues] = useState(initial)
  const [kept, setKept] = useState<readonly string[]>([])
  const [picked, setPicked] = useState<readonly (TokenKind | 'time')[]>([])
  const loaded = useDates(enabled)
  const readDates = loaded
    ? (text: string) => loaded.readDates(text, wallNow(timezone), getLocale())
    : null
  const read = enabled ? readTitle(title, { courses: readCourse ? courses : [], readDates }) : []
  const tokens = read.filter((t) => !kept.includes(t.text) && !picked.includes(t.kind))
  const found = (kind: TokenKind) => tokens.find((t) => t.kind === kind)
  const date = tokens.find((t) => t.kind === 'date')
  const shown: ChipValues = { ...values }
  for (const t of tokens) {
    if (t.kind === 'date') {
      shown.due_date = t.due_date
      if (!picked.includes('time')) shown.due_time = t.due_time
    } else if (t.kind === 'priority') shown.priority = t.priority
    else if (t.kind === 'repeat') shown.repeat = t.repeat
    else shown.course_id = t.course_id
  }
  const repeat = found('repeat')
  // "每周五 …" without a date says when it starts: the next of its days, else today. It wins
  // over the date a view starts with (Today, Scheduled), not over one picked or typed.
  const startsTheDate = repeat !== undefined && !date && !picked.includes('date')
  if (repeat?.kind === 'repeat' && startsTheDate) {
    shown.due_date = firstDue(repeat.repeat, isoDay(wallNow(timezone)))
  }
  const pick = (kind: TokenKind | 'time') => setPicked((current) => [...current, kind])
  return {
    title,
    setTitle,
    tokens,
    values: shown,
    /** The chips set by the title, tinted like its words. */
    fromTitle: {
      date: date !== undefined || startsTheDate,
      repeat: repeat !== undefined,
      time: date?.due_time != null && !picked.includes('time'),
      priority: found('priority') !== undefined,
      course: found('course') !== undefined,
    },
    /** The title to save: without the words read as properties. */
    savedTitle: stripTokens(title, tokens),
    keep: (token: Token) => setKept((current) => [...current, token.text]),
    change: (body: TaskUpdateInputBody) => {
      // A time picked by hand leaves the date to the title.
      if ('due_date' in body) pick('date')
      else if ('due_time' in body) pick('time')
      if ('priority' in body) pick('priority')
      if ('course_id' in body) pick('course')
      if ('repeat' in body) pick('repeat')
      // A repeat picked by hand keeps the date that came with the typed one ("every Fri").
      const carried =
        'repeat' in body && body.repeat && startsTheDate && shown.due_date
          ? { due_date: shown.due_date }
          : {}
      setValues((current) => {
        const next = { ...current, ...carried, ...body } as ChipValues
        // As saved tasks: no date, no repeat.
        return next.due_date ? next : { ...next, repeat: null }
      })
    },
    reset: () => {
      setTitle('')
      setValues(initial)
      setKept([])
      setPicked([])
    },
  }
}
