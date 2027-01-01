import type { Course, TaskCreateInputBody, TaskUpdateInputBody } from '@semestra/api-client'
import { useEffect, useRef, useState } from 'react'
import { isoDay } from '@/lib/day'
import { getLocale } from '@/paraglide/runtime'
import { wallNow } from '@/modules/schedule/time'
import { firstDue } from './repeat'
import type { ChipValues } from './components/TaskChips'
import { type NewTaskPlace, newTaskBody } from './new-task'
import { type NewTaskDraft, type UnsavedTask, unsavedTasks } from './unsaved'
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

const isBlank = (draft: NewTaskDraft) => !draft.title && !draft.notes && draft.picked.length === 0

/**
 * A new task being typed (M05 §5.1): its title and notes, and its chips with what the title says
 * on top. Words read as a date, a priority or a course set those chips and are left out of the
 * saved title. Pressing such a word keeps it as text; picking a chip by hand wins over the title.
 *
 * `add` sends it and starts the next one at once. When it is not saved, all of it comes back: into
 * the row while that is open and blank, else to `unsavedTasks`, which opens a row for it.
 */
export function useNewTaskDraft({
  place,
  draftKey,
  unsaved,
  open = true,
  courses,
  timezone,
  readCourse,
  enabled,
  onAdd,
}: {
  place: NewTaskPlace
  /** Where it is typed, as `unsavedTasks` names it. */
  draftKey: string
  /** The task this row opened for again, when it is not a new one. */
  unsaved: UnsavedTask | null
  /** False while its drawer slides away. */
  open?: boolean
  courses: readonly Course[]
  timezone: string
  readCourse: boolean
  /** The `smart_parsing` setting: off, the title is only a title. */
  enabled: boolean
  /** Resolves with the new task, or `undefined` when it was not saved. */
  onAdd: (body: TaskCreateInputBody) => Promise<unknown>
}) {
  const { initial } = place
  const blank: NewTaskDraft = { title: '', notes: '', values: initial, kept: [], picked: [] }
  const [draft, setDraft] = useState(unsaved?.draft ?? blank)
  const { title, notes, values, kept, picked } = draft
  const patch = (change: Partial<NewTaskDraft>) => setDraft((now) => ({ ...now, ...change }))
  const unsavedId = unsaved?.id
  // For the answer to a save, which comes long after the render that sent it.
  const takes = useRef(false)
  useEffect(() => {
    takes.current = open && isBlank(draft)
    return () => {
      takes.current = false
    }
  }, [open, draft])
  useEffect(
    () => () => {
      // Left open and blank on a page that went away: nothing to come back for.
      if (unsavedId !== undefined) unsavedTasks.forgetSent(draftKey, unsavedId)
    },
    [draftKey, unsavedId],
  )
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
  const savedTitle = stripTokens(title, tokens)
  return {
    title,
    setTitle: (next: string) => patch({ title: next }),
    notes,
    setNotes: (next: string) => patch({ notes: next }),
    blank: isBlank(draft),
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
    savedTitle,
    keep: (token: Token) => setDraft((now) => ({ ...now, kept: [...now.kept, token.text] })),
    change: (body: TaskUpdateInputBody) => {
      const picks: (TokenKind | 'time')[] = []
      // A time picked by hand leaves the date to the title.
      if ('due_date' in body) picks.push('date')
      else if ('due_time' in body) picks.push('time')
      if ('priority' in body) picks.push('priority')
      if ('course_id' in body) picks.push('course')
      if ('repeat' in body) picks.push('repeat')
      // A repeat picked by hand keeps the date that came with the typed one ("every Fri").
      const carried =
        'repeat' in body && body.repeat && startsTheDate && shown.due_date
          ? { due_date: shown.due_date }
          : {}
      setDraft((now) => {
        const next = { ...now.values, ...carried, ...body } as ChipValues
        return {
          ...now,
          picked: [...now.picked, ...picks],
          // As saved tasks: no date, no repeat.
          values: next.due_date ? next : { ...next, repeat: null },
        }
      })
    },
    /** Sends it and leaves the row blank for the next one; false without a title. */
    add: (): boolean => {
      if (!savedTitle) return false
      const body = newTaskBody(place, { title: savedTitle, notes, values: shown })
      setDraft(blank)
      if (unsavedId !== undefined) unsavedTasks.sent(draftKey, unsavedId)
      void onAdd(body).then((added) => {
        if (added) return
        if (takes.current) setDraft(draft)
        else unsavedTasks.add(draftKey, draft)
      })
      return true
    },
  }
}
