import type { Course, ImportItem, ImportSessionDetail } from '@semestra/api-client'
import { importsSessionDiscard, importsSessionRetry } from '@semestra/api-client'
import { importsSessionCommitMutation } from '@semestra/api-client/react-query'
import { useLocation } from '@tanstack/react-router'
import { type QueryKey, useMutation, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, CircleCheck, RefreshCw, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { invalidateOperations } from '@/app/api'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { UsageLimitNotice, useAiProblem } from '@/components/AiRequired'
import { useJob } from '@/hooks/use-job'
import { errorMessage, toastError } from '@/lib/errors'
import { cn } from '@/lib/utils'
import { courseColor, courseLabel } from '@/modules/academics/color'
import { ItemCheckbox, ReviewRow } from '@/modules/imports/components/ReviewRow'
import { useWorthKeeping } from '@/modules/imports/components/worth-keeping'
import { needsCheck } from '@/modules/imports/labels'
import {
  isPastedText,
  pastedAnchor,
  pastedCard,
  pastedInScope,
  type PastedScope,
  type StartingPaste,
  startingInScope,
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
import { useUnfinishedImports } from '@/modules/imports/unfinished'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/ui/dropdown-menu'
import { Progress } from '@/ui/progress'
import { Spinner } from '@/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/tooltip'
import { invalidateTasks } from '../queries'
import { markJustAdded } from '../just-added'
import { MotionLi, TaskListPresence, useRowPresence } from './presence'
import { CourseMenuItems } from './TaskChips'

type Shared = {
  programId: string
  /** The query of the tasks on screen: what was added and is not among them is said. */
  visibleKey: QueryKey
  courses: readonly Course[]
  hideCourse?: boolean
  /** Smaller, in a board card. */
  compact?: boolean
}

/**
 * Text pasted into a new to-do, read for its dates and reviewed where it was pasted (M05 §5.1,
 * M08 §4.4): at the end of the list, each import a block that goes from reading to its drafts and
 * then to the to-dos it added, in the list itself. The unfinished imports on the server are the source:
 * a page shows those of its scope (a term's, its courses' too) in every list, a board card those
 * pasted in it (kept with the import).
 * A block whose to-dos were added closes up; one that found nothing new stays as a line until
 * closed or the page is left.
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
        (origin ? pastedCard(session) === origin : pastedInScope(session, scope)),
    )
    .map((session) => session.id)
    .reverse() // oldest first, the newest last where it was pasted
  // Every import shown here stays until it is closed: one added or found to have nothing new
  // leaves the server's list, and stays in its place until it closes.
  const [shown, setShown] = useState<readonly string[]>([])
  const added = found.filter((id) => !shown.includes(id))
  if (added.length > 0) setShown([...shown, ...added])
  const [closed, setClosed] = useState<readonly string[]>([])
  // What an added import left to say: the to-dos not on screen, the calendar events it moved.
  const [notes, setNotes] = useState<Readonly<Record<string, string>>>({})
  const ids = [...shown, ...added].filter((id) => !closed.includes(id))
  return {
    ids,
    starting,
    notes,
    any: ids.length > 0 || starting.length > 0,
    close: (id: string) => setClosed([...closed, id]),
    /** Added: the block closes, or says what is not in sight. */
    settle: (id: string, note: string | null) =>
      note === null ? setClosed([...closed, id]) : setNotes({ ...notes, [id]: note }),
  }
}

export type PastedImportsState = ReturnType<typeof usePastedImports>

/** The blocks of `usePastedImports`, as list items. */
export function PastedImports({ state, ...shared }: Shared & { state: PastedImportsState }) {
  return (
    <>
      {/* A block closes up as it goes, so the rows below slide instead of jumping. */}
      <TaskListPresence>
        {state.ids.map((id) => (
          <PastedImport
            key={id}
            sessionId={id}
            note={state.notes[id]}
            onClose={() => state.close(id)}
            onSettle={(note) => state.settle(id, note)}
            {...shared}
          />
        ))}
      </TaskListPresence>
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
  const presence = useRowPresence(null, { enter: false, padY: compact ? 6 : 10 })
  return (
    <MotionLi
      {...presence}
      id={id}
      className={cn(
        'mt-1 scroll-mt-4 bg-muted/70',
        compact ? 'rounded-lg px-2 py-1.5 text-sm' : 'rounded-2xl px-3 py-2.5',
      )}
    >
      {children}
    </MotionLi>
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
  note,
  onClose,
  onSettle,
  ...shared
}: Shared & {
  sessionId: string
  note?: string
  onClose: () => void
  onSettle: (note: string | null) => void
}) {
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
  const props = { session, anchor, onClose, onSettle, ...shared }
  if (isReading(session)) return <Reading {...props} />
  if (session.status === 'failed') return <Failed {...props} />
  if (session.status === 'up_to_date') {
    return <Ended {...props} text={m.tasks_pasted_up_to_date()} />
  }
  // Added: its to-dos are in the list now and the block closed, or one line says what is not in
  // sight (another place showing the same import shows nothing).
  const failed = session.items.filter((item) => item.result?.error_code)
  if (session.status === 'committed' && failed.length === 0) {
    return note ? <Ended {...props} text={note} /> : null
  }
  return <Review {...props} />
}

type BlockProps = Shared & {
  session: ImportSessionDetail
  anchor: string
  onClose: () => void
  onSettle: (note: string | null) => void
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

function Failed({ session, anchor, compact }: BlockProps) {
  const queryClient = useQueryClient()
  const code = session.error_code ?? 'import.no_content'
  const problem = useAiProblem('extraction', code)
  const [busy, setBusy] = useState(false)
  // Seen: closing it ends the import (M08 §6.5).
  const close = () => {
    setBusy(true)
    void discardSession(queryClient, session.id)
  }
  // The text is kept on the server: the same import is read again.
  const retry = () => {
    setBusy(true)
    importsSessionRetry({ path: { session_id: session.id }, throwOnError: true })
      .then(({ data }) => {
        storeSession(queryClient, data)
        return invalidateOperations(queryClient, ['importsSessionList'])
      })
      .catch(toastError)
      .finally(() => setBusy(false))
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
          {problem?.limit ? null : (
            <Button
              variant={problem ? 'outline' : 'default'}
              size="sm"
              disabled={busy}
              onClick={retry}
            >
              <RefreshCw aria-hidden />
              {m.ai_action_retry()}
            </Button>
          )}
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

/** An import that found nothing new, or added what is not in sight: one line until closed. */
function Ended({ anchor, compact, onClose, text }: BlockProps & { text: string }) {
  const presence = useRowPresence(null, { enter: false, padY: 8 })
  return (
    <MotionLi
      {...presence}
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
    </MotionLi>
  )
}

function Review({ session, anchor, compact, onClose, onSettle, ...shared }: BlockProps) {
  const queryClient = useQueryClient()
  const [submitting, setSubmitting] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [discarding, setDiscarding] = useState(false)
  const [expanded, setExpanded] = useState<string | null>(null)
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
      const written = result.session.items.filter((i) => i.result && !i.result.error_code)
      if (written.length === result.session.items.filter((i) => i.result).length) {
        // All in: the to-dos come into the list before the block closes up in their favour;
        // those that went elsewhere (another list, a later day than Today) and events moved in
        // the calendar are said in one line instead.
        await invalidateTasks(queryClient)
        const listed = new Set(
          queryClient
            .getQueryData<{ items: { id: string }[] }>(shared.visibleKey)
            ?.items.map((task) => task.id),
        )
        const tasks = written.map(taskOf).filter((id) => id !== null)
        markJustAdded(tasks.filter((id) => listed.has(id)))
        onSettle(
          settledNote(
            tasks.filter((id) => !listed.has(id)).length,
            written.filter((i) => i.type === 'event' || i.type === 'event_patch').length,
          ),
        )
      }
      storeSession(queryClient, result.session)
      void invalidateOperations(queryClient, ['importsSessionList'])
    }
    setSubmitting(false)
  }
  const discard = () => {
    setDiscarding(true)
    void discardSession(queryClient, session.id)
  }
  // After a commit, only what could not be written is left to fix.
  const shown = committed ? session.items.filter((i) => i.result?.error_code) : session.items
  const sections = SECTIONS.map((section) => ({
    ...section,
    items: shown.filter((item) => (section.types as readonly string[]).includes(item.type)),
  })).filter((section) => section.items.length > 0)
  const count = session.items.length
  return (
    <Block id={anchor} compact={compact}>
      <Heading
        compact={compact}
        icon={OPEN_CIRCLE}
        title={
          committed
            ? m.imports_result_failed({ count: failedIds.length })
            : count === 1
              ? m.tasks_pasted_found_one()
              : m.tasks_pasted_found({ count })
        }
        excerpt={session.excerpt}
      />
      <div className={cn('mt-2 border-t border-foreground/5 pt-1', compact ? '-mx-2' : '-mx-3')}>
        {sections.map((section) => (
          <div key={section.key}>
            {sections.length > 1 ? (
              <div className="flex h-7 items-center px-3 text-xs text-muted-foreground">
                {section.label()}
              </div>
            ) : null}
            {section.items.map((item) => (
              <ReviewRow
                key={item.id}
                session={session}
                item={item}
                open={expanded === item.id}
                onToggle={(force) => setExpanded(expanded === item.id && !force ? null : item.id)}
                checkbox={<DecideBox session={session} item={item} />}
                aside={
                  shared.hideCourse || item.type.endsWith('_patch') ? null : (
                    <CoursePick session={session} item={item} courses={shared.courses} />
                  )
                }
              />
            ))}
          </div>
        ))}
      </div>
      <div className={cn('flex flex-wrap items-center gap-2 pt-2', compact ? 'pl-6.5' : 'pl-8')}>
        {committed ? (
          <Button variant="ghost" size="sm" className="mr-auto" onClick={onClose}>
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
          <span className="text-sm text-warning">{m.imports_needs_check({ count: toCheck })}</span>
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
            {toWrite.length === 1
              ? m.tasks_pasted_add_one()
              : m.tasks_pasted_add({ count: toWrite.length })}
          </Button>
        )}
      </div>
    </Block>
  )
}

/** What a pasted text becomes, under the import dialog's own section names. */
const SECTIONS = [
  { key: 'tasks', label: m.imports_dest_tasks, types: ['task', 'task_patch'] },
  { key: 'events', label: m.imports_section_events, types: ['event', 'event_patch'] },
] as const satisfies readonly { key: string; label: () => string; types: readonly string[] }[]

function useUpdate(item: ImportItem) {
  const save = useItemUpdate({ onError: toastError })
  return (body: { data?: Record<string, unknown>; decision?: 'accept' | 'reject' }) =>
    trackEdit(
      save
        .mutateAsync({ path: { session_id: item.session_id, item_id: item.id }, body })
        .catch(() => undefined), // reported by onError
    )
}

function DecideBox({ session, item }: { session: ImportSessionDetail; item: ImportItem }) {
  const update = useUpdate(item)
  return (
    <ItemCheckbox
      session={session}
      item={item}
      onCheckedChange={(accept) => update({ decision: accept ? 'accept' : 'reject' })}
    />
  )
}

function courseIdOf(ref: unknown): string | null {
  return typeof ref === 'string' && ref.startsWith('course:') ? ref.slice('course:'.length) : null
}

/** Where a to-do or event goes: its course, or none. */
function CoursePick({
  session,
  item,
  courses,
}: {
  session: ImportSessionDetail
  item: ImportItem
  courses: readonly Course[]
}) {
  const update = useUpdate(item)
  const courseId = courseIdOf(item.data.course_ref)
  const course = courses.find((c) => c.id === courseId)
  const editable = session.status === 'ready' && !item.result
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={!editable}
        render={
          <Button
            variant="ghost"
            size="xs"
            className={cn('max-w-40 font-normal', !course && 'text-muted-foreground')}
          />
        }
      >
        {course ? (
          <span
            aria-hidden
            className="size-2 shrink-0 rounded-full"
            style={{ backgroundColor: courseColor(course) }}
          />
        ) : null}
        <span className="truncate">{course ? courseLabel(course) : m.tasks_course_label()}</span>
        <ChevronDown aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <CourseMenuItems
          courseId={courseId}
          courses={courses}
          onPick={(id) => update({ data: { course_ref: id ? `course:${id}` : null } })}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** The to-do an item wrote: one it added, or one it moved. */
function taskOf(item: ImportItem): string | null {
  if (item.type === 'task') return item.result?.created_id ?? null
  if (item.type === 'task_patch') return item.result?.updated_id ?? null
  return null
}

/** What an added import says when not all of it is in sight; null when it all is. */
function settledNote(elsewhere: number, events: number): string | null {
  const parts = [
    elsewhere === 0
      ? null
      : elsewhere === 1
        ? m.tasks_pasted_added_elsewhere_one()
        : m.tasks_pasted_added_elsewhere({ count: elsewhere }),
    events === 0
      ? null
      : events === 1
        ? m.tasks_pasted_updated_events_one()
        : m.tasks_pasted_updated_events({ count: events }),
  ].filter((part) => part !== null)
  return parts.length > 0 ? parts.join(' · ') : null
}
