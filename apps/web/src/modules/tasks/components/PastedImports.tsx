import type {
  Course,
  ImportItem,
  ImportSessionDetail,
  TaskUpdateInputBody,
} from '@semestra/api-client'
import { importsSessionDiscard } from '@semestra/api-client'
import { importsSessionCommitMutation } from '@semestra/api-client/react-query'
import { useLocation } from '@tanstack/react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
  CalendarDays,
  CalendarX2,
  CircleCheck,
  Clock2,
  RefreshCw,
  ScanSearch,
  X,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { invalidateOperations } from '@/app/api'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { UsageLimitNotice, useAiProblem } from '@/components/AiRequired'
import { useJob } from '@/hooks/use-job'
import { errorMessage, toastError } from '@/lib/errors'
import { formatTime } from '@/lib/format'
import { TIME_INPUT } from '@/lib/time-input'
import { cn } from '@/lib/utils'
import {
  issueText,
  itemChanges,
  itemTitle,
  needsCheck,
  SETTLED,
  unsureFields,
} from '@/modules/imports/labels'
import {
  isPastedText,
  pastedAnchor,
  pastedInScope,
  pastedOrigin,
  type PastedScope,
  pastedText,
  type StartingPaste,
  startingInScope,
  startPastedImport,
  useStartingPastes,
} from '@/modules/imports/pasted'
import {
  settleEdits,
  storeSession,
  trackEdit,
  useImportSession,
  useItemUpdate,
} from '@/modules/imports/queries'
import { readingProgress } from '@/modules/imports/state'
import { isReading } from '@/modules/imports/status'
import type { EventData, TaskData } from '@/modules/imports/types'
import { useUnfinishedImports } from '@/modules/imports/unfinished'
import { useWorthKeeping } from '@/modules/imports/components/worth-keeping'
import { m } from '@/paraglide/messages'
import { Badge } from '@/ui/badge'
import { Button } from '@/ui/button'
import { Checkbox } from '@/ui/checkbox'
import { Field, FieldLabel } from '@/ui/field'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/ui/input-group'
import { Popover, PopoverContent, PopoverTrigger } from '@/ui/popover'
import { Progress } from '@/ui/progress'
import { Spinner } from '@/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/tooltip'
import type { Priority } from '../types'
import { type ChipPart, TaskChips, UNSURE_TINT } from './TaskChips'

type Shared = {
  programId: string
  courses: readonly Course[]
  /** The Program's today, for the date chips. */
  today: string
  hideCourse?: boolean
  /** Smaller, in a board card. */
  compact?: boolean
}

/**
 * Text pasted into a new to-do, read for its dates and reviewed where it was pasted (M05 §5.1,
 * M08 §4.4): at the end of the list, each import a block that goes from reading to its drafts and
 * then to one line saying what was added. The unfinished imports on the server are the source:
 * a page shows those of its scope (a term's, its courses' too), a board card those pasted in it.
 * Blocks that ended here (added, nothing new) stay as a line until closed or the page is left.
 */
export function usePastedImports({
  programId,
  scope,
  origin,
}: {
  programId: string
  scope: PastedScope
  /** A board card: only the texts pasted in it. */
  origin?: string
}) {
  const list = useUnfinishedImports(programId).data?.items ?? []
  const starting = useStartingPastes().filter((entry) =>
    origin ? entry.origin === origin : startingInScope(entry, scope),
  )
  const found = list
    .filter(
      (session) =>
        isPastedText(session) &&
        (origin ? pastedOrigin(session.id) === origin : pastedInScope(session, scope)),
    )
    .map((session) => session.id)
    .reverse() // oldest first, the newest last where it was pasted
  // Every import shown here stays until it is closed: one added or found to have nothing new
  // leaves the server's list, and still says so in its place.
  const [shown, setShown] = useState<readonly string[]>([])
  const added = found.filter((id) => !shown.includes(id))
  if (added.length > 0) setShown([...shown, ...added])
  const [closed, setClosed] = useState<readonly string[]>([])
  const ids = [...shown, ...added].filter((id) => !closed.includes(id))
  return {
    ids,
    starting,
    any: ids.length > 0 || starting.length > 0,
    close: (id: string) => setClosed([...closed, id]),
  }
}

export type PastedImportsState = ReturnType<typeof usePastedImports>

/** The blocks of `usePastedImports`, as list items. */
export function PastedImports({
  state,
  origin,
  ...shared
}: Shared & { state: PastedImportsState; origin?: string }) {
  return (
    <>
      {state.ids.map((id) => (
        <PastedImport
          key={id}
          sessionId={id}
          origin={origin}
          onClose={() => state.close(id)}
          {...shared}
        />
      ))}
      {state.starting.map((entry) => (
        <StartingBlock key={entry.key} entry={entry} compact={shared.compact} />
      ))}
    </>
  )
}

function Block({
  id,
  compact,
  children,
}: {
  id?: string
  compact?: boolean
  children: React.ReactNode
}) {
  return (
    <li
      id={id}
      className={cn(
        'mt-1 scroll-mt-4 bg-muted/70',
        compact ? 'rounded-lg px-2 py-1.5 text-sm' : 'rounded-2xl px-3 py-2.5',
      )}
    >
      {children}
    </li>
  )
}

/** The first line of a block: the state on the left, the text it read below it. */
function Heading({
  icon,
  title,
  excerpt,
  compact,
  action,
}: {
  icon: React.ReactNode
  title: string
  excerpt?: string | null
  compact?: boolean
  action?: React.ReactNode
}) {
  return (
    <div className={cn('flex items-start', compact ? 'gap-2' : 'gap-3')}>
      <span
        className={cn(
          'flex shrink-0 items-center justify-center',
          compact ? 'size-4.5' : 'mt-0.5 size-5',
        )}
      >
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <div className="font-medium">{title}</div>
        {excerpt ? (
          <p className={cn('truncate text-muted-foreground', compact ? 'text-xs' : 'text-sm')}>
            {excerpt}
          </p>
        ) : null}
      </div>
      {action}
    </div>
  )
}

const OPEN_CIRCLE = (
  <span className="size-full rounded-full border border-dashed border-muted-foreground/50" />
)

/** A text just sent: reading, from the moment the new to-do turned into it. */
function StartingBlock({ entry, compact }: { entry: StartingPaste; compact?: boolean }) {
  return (
    <Block compact={compact}>
      <Heading
        compact={compact}
        icon={<Spinner className="size-4 text-muted-foreground" />}
        title={m.tasks_pasted_reading()}
        excerpt={entry.text.replace(/\s+/g, ' ').trim()}
      />
      <ReadingBar progress={0} compact={compact} />
    </Block>
  )
}

function ReadingBar({
  progress,
  label,
  compact,
}: {
  progress: number
  label?: string
  compact?: boolean
}) {
  return (
    <div className={cn('flex items-center gap-3 pt-2', compact ? 'pl-6.5' : 'pl-8')}>
      <Progress value={progress} className="flex-1" />
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
        {label ?? `${Math.round(progress)}%`}
      </span>
    </div>
  )
}

function PastedImport({
  sessionId,
  origin,
  onClose,
  ...shared
}: Shared & { sessionId: string; origin?: string; onClose: () => void }) {
  const session = useImportSession(sessionId).data
  const { hash } = useLocation()
  const anchor = pastedAnchor(sessionId)
  const loaded = session !== undefined
  // Come to from the status line: scrolled to.
  useEffect(() => {
    if (loaded && hash === anchor) {
      document.getElementById(anchor)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    }
  }, [loaded, hash, anchor])
  if (!session || session.status === 'discarded') return null
  const props = { session, anchor, origin, onClose, ...shared }
  if (isReading(session)) return <Reading {...props} />
  if (session.status === 'failed') return <Failed {...props} />
  if (session.status === 'up_to_date') {
    return <Ended {...props} text={m.tasks_pasted_up_to_date()} />
  }
  const failed = session.items.filter((item) => item.result?.error_code)
  if (session.status === 'committed' && failed.length === 0) {
    return <Ended {...props} text={addedText(session)} />
  }
  return <Review {...props} />
}

type BlockProps = Shared & {
  session: ImportSessionDetail
  anchor: string
  origin?: string
  onClose: () => void
}

function discardSession(queryClient: ReturnType<typeof useQueryClient>, sessionId: string) {
  return importsSessionDiscard({ path: { session_id: sessionId }, throwOnError: true })
    .catch(toastError)
    .then(() => invalidateOperations(queryClient, ['importsSessionGet', 'importsSessionList']))
}

function Reading({ session, anchor, compact }: BlockProps) {
  const queryClient = useQueryClient()
  const job = useJob(session.job_id)
  const [stopping, setStopping] = useState(false)
  const progress = readingProgress(session, job.progress)
  return (
    <Block id={anchor} compact={compact}>
      <Heading
        compact={compact}
        icon={<Spinner className="size-4 text-muted-foreground" />}
        title={m.tasks_pasted_reading()}
        excerpt={session.excerpt}
        action={
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={m.ai_action_cancel()}
                  disabled={stopping}
                  onClick={() => {
                    setStopping(true)
                    // Stopping ends the import: nothing was read yet to keep.
                    void discardSession(queryClient, session.id)
                  }}
                />
              }
            >
              <X aria-hidden />
            </TooltipTrigger>
            <TooltipContent>{m.ai_action_cancel()}</TooltipContent>
          </Tooltip>
        }
      />
      <ReadingBar
        progress={progress}
        label={job.waiting ? job.stageLabel : undefined}
        compact={compact}
      />
    </Block>
  )
}

function Failed({ session, anchor, origin, compact, programId }: BlockProps) {
  const queryClient = useQueryClient()
  const code = session.error_code ?? 'import.no_content'
  const problem = useAiProblem('extraction', code)
  const text = pastedText(session.id)
  const [busy, setBusy] = useState(false)
  // Seen: closing it ends the import (M08 §6.5).
  const close = () => {
    setBusy(true)
    void discardSession(queryClient, session.id)
  }
  const retry = () => {
    if (!text) return
    setBusy(true)
    const { target } = session
    void discardSession(queryClient, session.id)
    startPastedImport(
      queryClient,
      programId,
      { courseId: target.course_id ?? null, termId: target.term_id ?? undefined },
      text,
      origin,
    ).catch(toastError)
  }
  const reason = problem?.title ?? errorMessage({ error: { code, params: {} } })
  return (
    <Block id={anchor} compact={compact}>
      <Heading
        compact={compact}
        icon={OPEN_CIRCLE}
        title={m.tasks_pasted_failed()}
        excerpt={session.excerpt}
      />
      <div className={cn('space-y-2 pt-2', compact ? 'pl-6.5' : 'pl-8')}>
        {problem?.limit ? (
          <UsageLimitNotice />
        ) : (
          <p className={cn('text-destructive', compact ? 'text-xs' : 'text-sm')}>{reason}</p>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button variant="ghost" size="sm" className="mr-auto" disabled={busy} onClick={close}>
            {m.common_close()}
          </Button>
          {text && !problem?.limit ? (
            <Button
              variant={problem ? 'outline' : 'default'}
              size="sm"
              disabled={busy}
              onClick={retry}
            >
              <RefreshCw aria-hidden />
              {m.ai_action_retry()}
            </Button>
          ) : null}
          {problem && !problem.limit ? (
            <Button size="sm" onClick={problem.fix}>
              {problem.action}
            </Button>
          ) : null}
        </div>
      </div>
    </Block>
  )
}

/** What was added, by kind: to-dos (new or updated) and calendar events. */
function addedText(session: ImportSessionDetail): string {
  const written = session.items.filter((item) => item.result && !item.result.error_code)
  const tasks = written.filter((item) => item.type === 'task' || item.type === 'task_patch').length
  const events = written.length - tasks
  if (tasks > 0 && events > 0) return m.tasks_pasted_added_both({ tasks, events })
  if (events > 0) return m.tasks_pasted_added_events({ count: events })
  return m.tasks_pasted_added_tasks({ count: tasks })
}

/** An import that ended here: one line in the list until it is closed. */
function Ended({ anchor, compact, onClose, text }: BlockProps & { text: string }) {
  return (
    <li
      id={anchor}
      className={cn(
        'mt-1 flex items-center text-muted-foreground',
        compact ? 'gap-2 px-2 py-1.5 text-xs' : 'gap-3 px-3 py-2 text-sm',
      )}
    >
      <CircleCheck
        aria-hidden
        className={cn('shrink-0 text-primary', compact ? 'size-4.5' : 'size-5')}
      />
      <span className="min-w-0 flex-1">{text}</span>
      <Button variant="ghost" size="icon-xs" aria-label={m.common_close()} onClick={onClose}>
        <X aria-hidden />
      </Button>
    </li>
  )
}

function Review({ session, anchor, compact, ...shared }: BlockProps) {
  const queryClient = useQueryClient()
  const [submitting, setSubmitting] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [discarding, setDiscarding] = useState(false)
  const keep = useWorthKeeping(session)
  const commit = useMutation({ ...importsSessionCommitMutation(), onError: toastError })
  const committed = session.status === 'committed'
  const failedIds = session.items.filter((i) => i.result?.error_code).map((i) => i.id)
  const toWrite = session.items.filter(
    (i) => i.decision === 'accept' && !(i.result && !i.result.error_code),
  )
  const toCheck = session.items.filter(needsCheck).length
  const runCommit = async (itemIds?: string[]) => {
    if (submitting) return
    setSubmitting(true)
    await settleEdits()
    const result = await commit
      .mutateAsync({ path: { session_id: session.id }, body: itemIds ? { item_ids: itemIds } : {} })
      .catch(() => null) // toastError showed it
    if (result) {
      storeSession(queryClient, result.session)
      void invalidateOperations(queryClient, ['importsSessionList'])
    }
    setSubmitting(false)
  }
  const discard = () => {
    setDiscarding(true)
    void discardSession(queryClient, session.id)
  }
  const editable = !committed
  return (
    <Block id={anchor} compact={compact}>
      <Heading
        compact={compact}
        icon={OPEN_CIRCLE}
        title={
          committed
            ? m.imports_result_failed({ count: failedIds.length })
            : m.tasks_pasted_found({ count: session.items.length })
        }
        excerpt={session.excerpt}
      />
      <ul className="mt-2 space-y-0.5 border-t border-foreground/5 pt-1.5">
        {session.items.map((item) => (
          <DraftRow
            key={item.id}
            item={item}
            editable={editable || Boolean(item.result?.error_code)}
            hidden={committed && !item.result?.error_code}
            compact={compact}
            {...shared}
          />
        ))}
      </ul>
      <div className={cn('flex flex-wrap items-center gap-2 pt-2', compact ? 'pl-6.5' : 'pl-8')}>
        {committed ? (
          <Button variant="ghost" size="sm" className="mr-auto" onClick={shared.onClose}>
            {m.common_close()}
          </Button>
        ) : (
          <>
            <Button
              variant="destructive"
              size="sm"
              className="mr-auto"
              disabled={discarding}
              onClick={() => (keep ? setConfirming(true) : discard())}
            >
              {m.imports_discard()}
            </Button>
            <ConfirmDialog
              open={confirming}
              onOpenChange={setConfirming}
              title={m.imports_discard_title()}
              description={m.imports_discard_description()}
              confirmLabel={m.imports_discard()}
              pending={discarding}
              onConfirm={discard}
            />
          </>
        )}
        {!committed && toCheck > 0 ? (
          <span className={cn('text-warning', compact ? 'text-xs' : 'text-sm')}>
            {m.imports_needs_check({ count: toCheck })}
          </span>
        ) : null}
        {committed ? (
          <Button size="sm" disabled={submitting} onClick={() => void runCommit(failedIds)}>
            {m.imports_retry_failed({ count: failedIds.length })}
          </Button>
        ) : (
          <Button
            size="sm"
            disabled={toWrite.length === 0 || submitting}
            onClick={() => void runCommit()}
          >
            {m.tasks_pasted_add({ count: toWrite.length })}
          </Button>
        )}
      </div>
    </Block>
  )
}

const TASK_PARTS: readonly ChipPart[] = ['date', 'time', 'priority', 'course']
const EVENT_PARTS: readonly ChipPart[] = ['date', 'course']

/** The chip each field read from the text shows in. */
const FIELD_PART: Partial<Record<string, ChipPart>> = {
  due_date: 'date',
  date: 'date',
  due_time: 'time',
  start_time: 'time',
  end_time: 'time',
}

function courseIdOf(ref: string | undefined): string | null {
  return ref?.startsWith('course:') ? ref.slice('course:'.length) : null
}

/**
 * One thing read from the text, drawn like a to-do: ticked to be added, its title and chips
 * changed in place (each change is saved to the import), what was read uncertainly tinted with
 * the words it was read from below. An event says so; a change to something added before shows
 * its old and new values.
 */
function DraftRow({
  item,
  editable,
  hidden,
  courses,
  today,
  hideCourse,
  compact,
}: Shared & { item: ImportItem; editable: boolean; hidden: boolean }) {
  const save = useItemUpdate({ onError: toastError })
  const update = (body: { data?: Record<string, unknown>; decision?: 'accept' | 'reject' }) =>
    trackEdit(
      save
        .mutateAsync({ path: { session_id: item.session_id, item_id: item.id }, body })
        .catch(() => undefined), // reported by onError
    )
  if (hidden) return null
  const patch = item.type.endsWith('_patch')
  const accepted = item.decision === 'accept'
  const unsure = accepted && !item.result ? unsureFields(item) : []
  const parts = new Set(unsure.flatMap((field) => FIELD_PART[field] ?? []))
  const issues = accepted ? item.issues.filter((issue) => !SETTLED.has(issue.code)) : []
  const quote = unsure.map((field) => item.evidence[field]?.quote).find(Boolean)
  const small = compact ? 'text-xs' : 'text-sm'
  return (
    <li
      className={cn(
        'flex items-start rounded-xl py-1.5',
        compact ? '-mx-1 gap-2 px-1' : '-mx-2 gap-3 px-2',
      )}
    >
      <Checkbox
        checked={accepted}
        disabled={!editable}
        aria-label={itemTitle(item)}
        className={cn('rounded-full', compact ? 'size-4.5' : 'mt-0.5 size-5')}
        onCheckedChange={(checked) => update({ decision: checked ? 'accept' : 'reject' })}
      />
      <div className={cn('min-w-0 flex-1 space-y-1', !accepted && 'opacity-60')}>
        <div className="flex min-w-0 items-center gap-2">
          {patch ? (
            <span className="truncate font-medium">{itemTitle(item)}</span>
          ) : (
            <DraftTitle
              key={itemTitle(item)}
              title={itemTitle(item)}
              disabled={!editable}
              compact={compact}
              onSave={(title) => update({ data: { title } })}
            />
          )}
          <KindBadge item={item} />
        </div>
        {patch ? (
          <ul className={cn('text-muted-foreground', small)}>
            {itemChanges(item).map((change) => (
              <li key={`${change.field}-${change.to}`}>
                {change.field ? `${change.field} ` : null}
                {change.from ? <s>{change.from}</s> : null}
                {change.from ? ' → ' : null}
                <span className="text-foreground">{change.to}</span>
              </li>
            ))}
          </ul>
        ) : item.type === 'task' ? (
          <TaskChips
            task={taskValues(item.data as TaskData)}
            courses={courses}
            today={today}
            hideCourse={hideCourse}
            managed={!editable}
            parts={TASK_PARTS}
            unsure={parts}
            onChange={(body) => update({ data: taskData(body) })}
          />
        ) : item.type === 'event' ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <TaskChips
              task={eventValues(item.data as EventData)}
              courses={courses}
              today={today}
              hideCourse={hideCourse}
              managed={!editable}
              parts={EVENT_PARTS}
              unsure={parts}
              onChange={(body) => update({ data: eventData(body) })}
            />
            {(item.data as EventData).date ? (
              <EventTime
                event={item.data as EventData}
                disabled={!editable}
                unsure={parts.has('time')}
                onSave={(data) => update({ data })}
              />
            ) : null}
          </div>
        ) : null}
        {quote ? (
          <p className={cn('flex items-center gap-1.5 text-muted-foreground', small)}>
            <ScanSearch aria-hidden className="size-3.5 shrink-0 text-warning" />
            <span className="min-w-0 truncate">{m.tasks_pasted_quote({ quote })}</span>
            {editable ? (
              <Button
                variant="link"
                size="xs"
                className="h-auto shrink-0 p-0"
                onClick={() =>
                  trackEdit(
                    save
                      .mutateAsync({
                        path: { session_id: item.session_id, item_id: item.id },
                        body: { confirmed: unsure },
                      })
                      .catch(() => undefined),
                  )
                }
              >
                {m.imports_unsure_ok()}
              </Button>
            ) : null}
          </p>
        ) : null}
        {issues.map((issue) => (
          <p key={issue.code} className={cn('text-warning', small)}>
            {issueText(issue)}
          </p>
        ))}
        {item.result?.error_code ? (
          <p className={cn('text-destructive', small)}>
            {errorMessage({ error: { code: item.result.error_code, params: {} } })}
          </p>
        ) : null}
      </div>
    </li>
  )
}

/** The title as text that can be changed where it is: saved on Enter or leaving it. */
function DraftTitle({
  title,
  disabled,
  compact,
  onSave,
}: {
  title: string
  disabled: boolean
  compact?: boolean
  onSave: (title: string) => void
}) {
  const [value, setValue] = useState(title)
  const finish = () => {
    const next = value.trim()
    if (next && next !== title) onSave(next)
    else setValue(title)
  }
  return (
    <input
      aria-label={m.imports_field_title()}
      className={cn(
        'field-sizing-content max-w-full min-w-8 truncate rounded-sm bg-transparent p-0 font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
        compact ? 'text-sm' : 'text-base',
      )}
      value={value}
      maxLength={200}
      disabled={disabled}
      onChange={(event) => setValue(event.target.value)}
      onBlur={finish}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Enter') {
          event.preventDefault()
          event.currentTarget.blur()
        }
        if (event.key === 'Escape') {
          event.preventDefault()
          setValue(title)
        }
      }}
    />
  )
}

function KindBadge({ item }: { item: ImportItem }) {
  let label: string | null = null
  let Icon = CalendarDays
  if (item.type.endsWith('_patch')) {
    label = m.tasks_pasted_kind_update()
  } else if (item.type === 'event') {
    const kind = (item.data as EventData).kind
    if (kind === 'no_class') {
      label = m.tasks_pasted_kind_no_class()
      Icon = CalendarX2
    } else {
      label = kind === 'exam' ? m.tasks_pasted_kind_exam() : m.tasks_pasted_kind_event()
    }
  }
  if (!label) return null
  return (
    <Badge variant="outline" className="shrink-0 border-0 bg-background/70 text-muted-foreground">
      <Icon aria-hidden />
      {label}
    </Badge>
  )
}

function taskValues(data: TaskData) {
  return {
    due_date: data.due_date ?? null,
    due_time: data.due_time ?? null,
    repeat: null,
    priority: (data.priority ?? 'none') as Priority,
    course_id: courseIdOf(data.course_ref),
    flagged: false,
  }
}

function courseRef(courseId: string | null | undefined) {
  return courseId ? `course:${courseId}` : null
}

/** A chip's change as the draft task's fields. */
function taskData(body: TaskUpdateInputBody): Record<string, unknown> {
  const data: Record<string, unknown> = {}
  if ('due_date' in body) data.due_date = body.due_date
  if ('due_time' in body) data.due_time = body.due_time
  if ('priority' in body) data.priority = body.priority
  if ('course_id' in body) data.course_ref = courseRef(body.course_id)
  return data
}

function eventValues(data: EventData) {
  return {
    due_date: data.date ?? null,
    due_time: null,
    repeat: null,
    priority: 'none' as Priority,
    course_id: courseIdOf(data.course_ref),
    flagged: false,
  }
}

function eventData(body: TaskUpdateInputBody): Record<string, unknown> {
  const data: Record<string, unknown> = {}
  if ('due_date' in body) data.date = body.due_date
  if ('course_id' in body) data.course_ref = courseRef(body.course_id)
  return data
}

/** An event's hours, or "All day": a click opens its start and end. */
function EventTime({
  event,
  disabled,
  unsure,
  onSave,
}: {
  event: EventData
  disabled: boolean
  unsure: boolean
  onSave: (data: Record<string, unknown>) => void
}) {
  const start = event.all_day ? '' : (event.start_time?.slice(0, 5) ?? '')
  const end = event.all_day ? '' : (event.end_time?.slice(0, 5) ?? '')
  const at = (time: string) => formatTime(`${event.date}T${time}`)
  const label = start ? (end ? `${at(start)}–${at(end)}` : at(start)) : m.imports_field_all_day()
  const saveTime = (field: 'start_time' | 'end_time', value: string) => {
    const current = field === 'start_time' ? start : end
    if (value === current) return
    if (field === 'start_time' && !value) {
      onSave({ all_day: true, start_time: null, end_time: null })
      return
    }
    onSave({ [field]: value || null, all_day: false })
  }
  return (
    <Popover>
      <PopoverTrigger
        disabled={disabled}
        render={
          <Button
            type="button"
            variant={start ? 'secondary' : 'outline'}
            size="xs"
            className={cn(
              'rounded-full font-normal',
              !start && 'text-muted-foreground',
              unsure && UNSURE_TINT,
            )}
          />
        }
      >
        <Clock2 aria-hidden />
        {label}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-56 space-y-3">
        <TimeField
          key={`s${start}`}
          label={m.imports_field_start_time()}
          value={start}
          onSave={(v) => saveTime('start_time', v)}
        />
        <TimeField
          key={`e${end}`}
          label={m.imports_field_end_time()}
          value={end}
          onSave={(v) => saveTime('end_time', v)}
        />
        {start ? (
          <Button
            variant="ghost"
            size="sm"
            className="w-full"
            onClick={() => onSave({ all_day: true, start_time: null, end_time: null })}
          >
            {m.imports_field_all_day()}
          </Button>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}

function TimeField({
  label,
  value,
  onSave,
}: {
  label: string
  value: string
  onSave: (value: string) => void
}) {
  const [draft, setDraft] = useState(value)
  return (
    <Field orientation="horizontal">
      <FieldLabel className="w-12 shrink-0 font-normal">{label}</FieldLabel>
      <InputGroup className="h-8">
        <InputGroupInput
          type="time"
          aria-label={label}
          className={cn(TIME_INPUT, 'text-sm')}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => onSave(draft)}
        />
        <InputGroupAddon>
          <Clock2 aria-hidden />
        </InputGroupAddon>
      </InputGroup>
    </Field>
  )
}
