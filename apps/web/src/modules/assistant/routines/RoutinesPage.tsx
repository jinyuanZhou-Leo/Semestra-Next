import type {
  PresetOut,
  RoutineList as Listed,
  RoutineOut,
  RoutineRunOut,
} from '@semestra/api-client'
import { LIST_FRAME, LIST_ROW, LIST_ROW_BASE, LIST_ROW_LINK, LIST_SEPARATOR } from '@/lib/list-row'
import {
  agentRoutineDeleteMutation,
  agentRoutineGetOptions,
  agentRoutineListOptions,
  agentRoutineRunAgainMutation,
  agentRoutineRunListOptions,
  agentRoutineRunNowMutation,
  agentRoutineUpdateMutation,
} from '@semestra/api-client/react-query'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlarmClock,
  Award,
  CalendarClock,
  CalendarRange,
  Check,
  CircleAlert,
  CircleDashed,
  CircleSlash,
  Clock,
  ClockFading,
  type LucideIcon,
  Megaphone,
  NotebookPen,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  ShieldAlert,
  Sun,
  Trash2,
  Zap,
} from 'lucide-react'
import { type ReactNode, useEffect, useEffectEvent, useState } from 'react'
import { toast } from 'sonner'
import { invalidateOperations, toApiError } from '@/app/api'
import { preload } from '@/app/extensions'
import { ShellToolbar } from '@/app/host/ShellToolbar'
import { RowMenu } from '@/app/settings/SettingsTable'
import { AiRequired, useAiGate } from '@/components/AiRequired'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { RetryAlert } from '@/components/RetryAlert'
import { useDialogTarget } from '@/lib/dialog-target'
import { errorText, toastError } from '@/lib/errors'
import { cn } from '@/lib/utils'
import { courseLabel } from '@/modules/academics/color'
import { useCourses, useProgramTimezone } from '@/modules/academics/queries'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Progress } from '@/ui/progress'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/ui/dropdown-menu'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/ui/empty'
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemSeparator,
  ItemTitle,
} from '@/ui/item'
import { Skeleton } from '@/ui/skeleton'
import { Spinner } from '@/ui/spinner'
import { Switch } from '@/ui/switch'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/tooltip'
import { FileRefChip, RefChip } from '../components/RefChip'
import { SessionColumn } from '../components/SessionColumn'
import { useSessionEditing } from '../components/SessionList'
import { capabilityTitle } from '../labels'
import { permissionLabel } from './permission'
import { segments } from '../prompt'
import { presetsOptions, routineSaved } from './queries'
import { RoutineDialog } from '../on-demand'
import { wallTime } from './schedule'
import { triggerItemText } from './TriggerChips'
import { presetTriggerText, triggerCount, triggerText } from './trigger'
import { OnDemand } from '@/components/OnDemand'

type Navigate = {
  /** A conversation, or null for a new one. */
  session: (id: string | null) => void
  /** A routine, or null for the list. */
  routine: (id: string | null) => void
}

/**
 * The routines of a Program (M12 自动任务) on the assistant page: the list with the presets to add
 * from, or one routine with its prompt and runs. The conversations stay in the column on the left, as on the chat page.
 */
export function RoutinesPage({
  programId,
  routineId,
  navigate,
}: {
  programId: string
  routineId: string | null
  navigate: Navigate
}) {
  const editing = useSessionEditing()
  return (
    <div className="flex h-full min-h-0 flex-col">
      <ShellToolbar>
        <h1 className="flex min-w-0 items-center gap-0.5 font-heading text-sm font-semibold">
          {routineId ? (
            <>
              <button
                type="button"
                className="shrink-0 rounded-md px-1.5 py-1 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/30 focus-visible:outline-none"
                onClick={() => navigate.routine(null)}
              >
                {m.routines_title()}
              </button>
            </>
          ) : (
            <span className="truncate px-1.5">{m.routines_title()}</span>
          )}
        </h1>
      </ShellToolbar>
      <div className="flex min-h-0 flex-1 @page-lg/main:gap-6 @page-lg/main:pt-2 @page-lg/main:pl-4">
        <SessionColumn
          className="hidden @page-lg/main:flex"
          activeId={null}
          programId={programId}
          routinesActive
          onRoutines={() => navigate.routine(null)}
          onSelect={(id) => navigate.session(id)}
          onNew={() => navigate.session(null)}
          editing={editing}
        />
        <div
          className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pb-8"
          // A routine's dialog opens from the list, the presets and a routine's menu: it loads as
          // the pointer or focus comes here.
          onPointerEnter={() => void preload(RoutineDialog)}
          onFocus={() => void preload(RoutineDialog)}
        >
          {routineId ? (
            <RoutineDetail programId={programId} routineId={routineId} navigate={navigate} />
          ) : (
            <RoutineList programId={programId} navigate={navigate} />
          )}
        </div>
      </div>
      {editing.dialogs}
    </div>
  )
}

/** Turns it on or off, edits, runs now, deletes: shared by the list and the detail. */
function useRoutineActions(
  programId: string,
  on: {
    created?: (routine: RoutineOut) => void
    deleted?: () => void
    /** "Run now": the run's conversation, once it has one. */
    started: (sessionId: string) => void
  },
) {
  const queryClient = useQueryClient()
  const gate = useAiGate('chat')
  // Account-wide, whatever Program's routines the list holds.
  const listed = useQuery(agentRoutineListOptions({ query: { program_id: programId } })).data
  const atLimit = listed ? listed.enabled_count >= listed.enabled_limit : false
  const [started, setStarted] = useState<{ routineId: string; runId: string } | null>(null)
  const edit = useDialogTarget<{ routine: RoutineOut | null; preset: PresetOut | null }>()
  const deleting = useDialogTarget<RoutineOut>()
  const update = useMutation({
    ...agentRoutineUpdateMutation(),
    onSuccess: (saved) => routineSaved(queryClient, saved),
  })
  const runNow = useMutation({
    ...agentRoutineRunNowMutation(),
    onSuccess: (result, { path }) => {
      setStarted({ routineId: path.id, runId: result.run_id })
      void invalidateOperations(queryClient, ['agentRoutineRunList', 'agentRoutineGet'])
    },
    onError: toastError,
  })
  const runAgain = useMutation({
    ...agentRoutineRunAgainMutation(),
    onSuccess: () => {
      void invalidateOperations(queryClient, ['agentRoutineRunList', 'agentRoutineGet'])
    },
    onError: toastError,
  })
  const remove = useMutation({
    ...agentRoutineDeleteMutation(),
    onSuccess: () => {
      deleting.close()
      void invalidateOperations(queryClient, ['agentRoutineList'])
      on.deleted?.()
    },
    onError: toastError,
  })
  const dialogs = (
    <>
      {started ? <OpenWhenStarted {...started} onOpen={on.started} /> : null}
      {edit.target ? (
        <OnDemand open={edit.open} onFailed={edit.close}>
          <RoutineDialog
            programId={programId}
            routine={edit.target.routine}
            preset={edit.target.preset}
            onSaved={(saved) => !edit.target?.routine && on.created?.(saved)}
            {...edit.props}
          />
        </OnDemand>
      ) : null}
      <ConfirmDialog
        {...deleting.props}
        title={m.routines_delete_title()}
        description={archivedText(deleting.target?.conversations ?? 0)}
        confirmLabel={m.routines_delete()}
        pending={remove.isPending}
        onConfirm={() => deleting.target && remove.mutate({ path: { id: deleting.target.id } })}
      />
    </>
  )
  return {
    dialogs,
    create: (preset: PresetOut | null = null) => edit.show({ routine: null, preset }),
    edit: (routine: RoutineOut) => edit.show({ routine, preset: null }),
    remove: (routine: RoutineOut) => deleting.show(routine),
    toggle: (routine: RoutineOut, enabled: boolean) =>
      update.mutate(
        { path: { id: routine.id }, body: { enabled } },
        {
          onError: (error) => {
            // A "once" routine whose time has passed: the time is what to change.
            if (!timePassed(error)) return toastError(error)
            toast.error(m.routines_turn_on_time_passed(), {
              action: {
                label: m.routines_edit(),
                onClick: () => edit.show({ routine, preset: null }),
              },
            })
          },
        },
      ),
    runNow: (routine: RoutineOut) => runNow.mutate({ path: { id: routine.id } }),
    runAgain: (run: RoutineRunOut) =>
      runAgain.mutate(
        { path: { id: run.id } },
        { onSuccess: (result) => setStarted({ routineId: run.routine_id, runId: result.run_id }) },
      ),
    running: runNow.isPending || runAgain.isPending,
    /** Another one cannot be turned on: said beside each switch that is off. */
    atLimit,
    limit: listed?.enabled_limit ?? 0,
    // Nothing would answer now (no model, the monthly AI limit): said beside the detail's button.
    blocked: gate?.blocking ?? false,
  }
}

function timePassed(error: unknown): boolean {
  const errors = (toApiError(error).params.errors ?? []) as { code?: string }[]
  return errors.some((e) => e.code === 'routine_time_passed')
}

type Actions = ReturnType<typeof useRoutineActions>

/**
 * After "Run now" the user is on the page waiting for it: its conversation opens as soon as the
 * run has one (the run list follows it through the routine's events). A run that does not
 * start stays on the page with its reason.
 */
function OpenWhenStarted({
  routineId,
  runId,
  onOpen,
}: {
  routineId: string
  runId: string
  onOpen: (sessionId: string) => void
}) {
  const runs = useQuery(agentRoutineRunListOptions({ path: { id: routineId } }))
  const sessionId = runs.data?.items.find((run) => run.id === runId)?.session_id ?? null
  const open = useEffectEvent(onOpen)
  useEffect(() => {
    if (sessionId) open(sessionId)
  }, [sessionId])
  return null
}

/**
 * How many routines are on of the most: the account's, so said as all Programs' when some of them
 * are in other Programs (the page lists this one's). A bar shows how near the limit is.
 */
function EnabledCount({ listed }: { listed: Listed | undefined }) {
  const count = listed?.enabled_count ?? 0
  const limit = listed?.enabled_limit ?? 0
  const full = limit > 0 && count >= limit
  return (
    <Progress
      value={limit > 0 ? Math.min(100, (count / limit) * 100) : 0}
      className={cn(
        'w-36 shrink-0 flex-col gap-1.5 [&_[data-slot=progress-track]]:h-1.5',
        full && '[&_[data-slot=progress-indicator]]:bg-destructive',
      )}
    >
      <div className="flex items-baseline justify-between gap-2 text-xs text-muted-foreground">
        <span className="truncate">
          {listed && listed.enabled_elsewhere > 0
            ? m.routines_enabled_label_all()
            : m.routines_enabled_label()}
        </span>
        <span
          className={cn(
            'text-sm font-medium text-foreground tabular-nums',
            full && 'text-destructive',
          )}
        >
          {count}
          <span className="font-normal text-muted-foreground">/{limit}</span>
        </span>
      </div>
    </Progress>
  )
}

/** Turns it on or off; at the account's limit one that is off says why it cannot be turned on. */
function EnableSwitch({ routine, actions }: { routine: RoutineOut; actions: Actions }) {
  const blocked = actions.atLimit && !routine.enabled
  const control = (
    <Switch
      checked={routine.enabled}
      disabled={blocked}
      aria-label={m.routines_enabled({ title: routine.title })}
      onCheckedChange={(on) => actions.toggle(routine, on)}
    />
  )
  return blocked ? (
    <IconTip label={m.routines_limit_tip({ limit: actions.limit })}>{control}</IconTip>
  ) : (
    control
  )
}

function MenuItems({ routine, actions }: { routine: RoutineOut; actions: Actions }) {
  return (
    <>
      <DropdownMenuItem onClick={() => actions.edit(routine)}>
        <Pencil aria-hidden />
        {m.routines_edit()}
      </DropdownMenuItem>
      {routine.event ? null : (
        <DropdownMenuItem
          disabled={actions.running || actions.blocked}
          onClick={() => actions.runNow(routine)}
        >
          <Play aria-hidden />
          {m.routines_run_now()}
        </DropdownMenuItem>
      )}
      <DropdownMenuSeparator />
      <DropdownMenuItem variant="destructive" onClick={() => actions.remove(routine)}>
        <Trash2 aria-hidden />
        {m.routines_delete()}
      </DropdownMenuItem>
    </>
  )
}

/** Deleting a routine archives its runs' conversations (they are kept): how many. */
function archivedText(count: number): string | null {
  if (count === 0) return null
  return count === 1 ? m.routines_delete_archived_one() : m.routines_delete_archived({ count })
}

/** "Every weekday at 08:00 · Next Dec 1 08:00", "New announcement in all courses", or "· Off". */
function whenText(
  routine: RoutineOut,
  timezone: string | undefined,
  names: ReadonlyMap<string, string>,
): string {
  const trigger = triggerText(routine, names)
  const next = routine.enabled
    ? routine.next_run_at
      ? m.routines_next({ when: wallTime(routine.next_run_at, timezone) })
      : null
    : m.routines_off()
  return next ? `${trigger} · ${next}` : trigger
}

/** The Program's course names, for what an event routine looks at. */
function useCourseNames(programId: string): ReadonlyMap<string, string> {
  const courses = useCourses(programId).data?.items ?? []
  return new Map(courses.map((course) => [course.id, courseLabel(course)]))
}

function RoutineIcon({ routine }: { routine: Pick<RoutineOut, 'event'> }) {
  return routine.event ? <Zap aria-hidden /> : <CalendarClock aria-hidden />
}

/** A routine that may delete is told apart in the list (the others say it on their page). */
function FullAccessMark() {
  return (
    <IconTip label={m.routines_permission_all()}>
      <ShieldAlert
        aria-label={m.routines_permission_all()}
        className="relative z-10 size-3.5 shrink-0 text-destructive"
      />
    </IconTip>
  )
}

function UnreadDot({ label }: { label: string }) {
  return (
    <span className="inline-flex size-1.5 shrink-0 rounded-full bg-primary">
      <span className="sr-only">{label}</span>
    </span>
  )
}

function RoutineList({ programId, navigate }: { programId: string; navigate: Navigate }) {
  const list = useQuery(agentRoutineListOptions({ query: { program_id: programId } }))
  const timezone = useProgramTimezone(programId)
  const actions = useRoutineActions(programId, {
    created: (r) => navigate.routine(r.id),
    started: navigate.session,
  })
  const names = useCourseNames(programId)
  const presets = useQuery(presetsOptions())
  const items = list.data?.items ?? []

  // The presets are part of the first view: it does not grow when they arrive.
  if (list.isPending || presets.isPending) {
    return (
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-2 pt-2">
        <Skeleton className="h-16 rounded-2xl" />
        <Skeleton className="h-16 rounded-2xl" />
      </div>
    )
  }
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-4 pt-2">
      {items.length === 0 ? (
        <Empty className="flex-none border-0 p-0 py-4">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <CalendarClock aria-hidden />
            </EmptyMedia>
            <EmptyTitle>{m.routines_empty_title()}</EmptyTitle>
            <EmptyDescription>{m.routines_description()}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button onClick={() => actions.create()}>
              <Plus aria-hidden />
              {m.routines_new_title()}
            </Button>
          </EmptyContent>
        </Empty>
      ) : (
        <>
          <div className="flex items-end justify-between gap-4">
            <p className="text-sm text-muted-foreground">{m.routines_description()}</p>
            <div className="flex shrink-0 items-center gap-4">
              <EnabledCount listed={list.data} />
              <Button size="sm" onClick={() => actions.create()}>
                <Plus aria-hidden />
                {m.routines_new()}
              </Button>
            </div>
          </div>
          <ItemGroup className={LIST_FRAME}>
            {items.map((routine, i) => (
              <div key={routine.id}>
                {i > 0 ? <ItemSeparator className={LIST_SEPARATOR} /> : null}
                <Item className={LIST_ROW}>
                  <ItemMedia variant="icon">
                    <RoutineIcon routine={routine} />
                  </ItemMedia>
                  <ItemContent className="min-w-0">
                    <ItemTitle className="w-full">
                      <button
                        type="button"
                        className={LIST_ROW_LINK}
                        onClick={() => navigate.routine(routine.id)}
                      >
                        {routine.title}
                      </button>
                      {routine.permission === 'all' ? <FullAccessMark /> : null}
                      {routine.unread > 0 ? <UnreadDot label={m.routines_unread()} /> : null}
                    </ItemTitle>
                    <ItemDescription className="truncate">
                      {whenText(routine, timezone, names)}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions className="relative z-10">
                    <EnableSwitch routine={routine} actions={actions} />
                    <RowMenu label={m.routines_actions({ title: routine.title })}>
                      <MenuItems routine={routine} actions={actions} />
                    </RowMenu>
                  </ItemActions>
                </Item>
              </div>
            ))}
          </ItemGroup>
        </>
      )}
      <Presets
        presets={presets.data?.items ?? []}
        added={new Set(items.map((r) => r.preset))}
        onAdd={actions.create}
      />
      {actions.dialogs}
    </div>
  )
}

const PRESET_ICONS: Record<PresetOut['id'], LucideIcon> = {
  announcement_changes: Megaphone,
  daily_plan: Sun,
  weekly_review: CalendarRange,
  grade_insight: Award,
  assignment_brief: NotebookPen,
  due_check: AlarmClock,
}

/** The presets not added yet; none left, no section. */
function Presets({
  presets: all,
  added,
  onAdd,
}: {
  presets: readonly PresetOut[]
  added: ReadonlySet<string | null | undefined>
  onAdd: (preset: PresetOut) => void
}) {
  const presets = all.filter((preset) => !added.has(preset.id))
  if (presets.length === 0) return null
  return (
    <section className="mt-4 space-y-3">
      <h3 className="font-heading text-sm font-medium">{m.routines_presets()}</h3>
      <div className="grid gap-3 @page-lg/main:grid-cols-2">
        {presets.map((preset) => {
          const Icon = PRESET_ICONS[preset.id]
          return (
            <button
              key={preset.id}
              type="button"
              className="flex flex-col gap-2 rounded-2xl border p-4 text-left transition-colors outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/30"
              onClick={() => onAdd(preset)}
            >
              <span className="flex items-center gap-2.5">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted">
                  <Icon aria-hidden className="size-4" />
                </span>
                <span className="min-w-0 truncate text-sm font-medium">{preset.title}</span>
              </span>
              <span className="text-sm text-muted-foreground">{preset.description}</span>
              <span className="flex items-center gap-1.5 text-xs text-muted-foreground [&_svg]:size-3.5">
                <RoutineIcon routine={preset} />
                {presetTriggerText(preset)}
              </span>
            </button>
          )
        })}
      </div>
    </section>
  )
}

function RoutineDetail({
  programId,
  routineId,
  navigate,
}: {
  programId: string
  routineId: string
  navigate: Navigate
}) {
  const query = useQuery(agentRoutineGetOptions({ path: { id: routineId } }))
  const runs = useQuery(agentRoutineRunListOptions({ path: { id: routineId } }))
  const timezone = useProgramTimezone(programId)
  const actions = useRoutineActions(programId, {
    deleted: () => navigate.routine(null),
    started: navigate.session,
  })
  const names = useCourseNames(programId)
  const gate = useAiGate('chat')
  const routine = query.data

  if (query.isError && toApiError(query.error).status !== 404) {
    // The server failed, which says nothing about whether the routine exists.
    return (
      <RetryAlert
        error={query.error}
        className="mx-auto max-w-xl"
        onRetry={() => void query.refetch()}
      />
    )
  }
  if (query.isError) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <CalendarClock aria-hidden />
          </EmptyMedia>
          <EmptyTitle>{m.routines_not_found()}</EmptyTitle>
        </EmptyHeader>
        <EmptyContent>
          <Button variant="outline" onClick={() => navigate.routine(null)}>
            {m.routines_back()}
          </Button>
        </EmptyContent>
      </Empty>
    )
  }
  if (!routine) {
    return (
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 pt-2">
        <Skeleton className="h-12 rounded-xl" />
        <Skeleton className="h-24 rounded-2xl" />
      </div>
    )
  }
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 pt-2">
      {/* The title keeps 15rem before the controls move under it (as `ViewHeader`). */}
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-60">
          <h2 className="truncate font-heading text-lg font-semibold">{routine.title}</h2>
          <p className="text-sm text-muted-foreground">
            <span>{whenText(routine, timezone, names)}</span>
            {' · '}
            <span className={cn(routine.permission === 'all' && 'text-destructive')}>
              {permissionLabel(routine.permission)}
            </span>
          </p>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <EnableSwitch routine={routine} actions={actions} />
          <Button variant="outline" size="sm" onClick={() => actions.edit(routine)}>
            <Pencil aria-hidden />
            {m.routines_edit()}
          </Button>
          {/* One on an event runs when it happens; the line under the title says on what. */}
          {routine.event ? null : (
            <AiRequired purpose="chat">
              <Button
                variant="outline"
                size="sm"
                disabled={actions.running}
                onClick={() => actions.runNow(routine)}
              >
                <Play aria-hidden />
                {m.routines_run_now()}
              </Button>
            </AiRequired>
          )}
          <RowMenu label={m.routines_actions({ title: routine.title })}>
            <DropdownMenuItem variant="destructive" onClick={() => actions.remove(routine)}>
              <Trash2 aria-hidden />
              {m.routines_delete()}
            </DropdownMenuItem>
          </RowMenu>
        </div>
      </div>
      <section className="space-y-3">
        <h3 className="font-heading text-sm font-medium">{m.routines_prompt()}</h3>
        <p className="rounded-2xl border px-4 py-3 text-sm leading-6 whitespace-pre-wrap">
          {segments(routine.prompt, routine.references).map((part, i) =>
            typeof part === 'string' ? (
              part
            ) : part.kind === 'file' ? (
              <FileRefChip key={i} chip={part} />
            ) : (
              <RefChip key={i} chip={part} />
            ),
          )}
        </p>
      </section>
      <section className="space-y-3">
        <h3 className="font-heading text-sm font-medium">{m.routines_runs()}</h3>
        {/* One on an event has no Run now to say it, so "Run again" below says it here. */}
        {routine.event && gate?.blocking ? (
          <p className="text-xs text-muted-foreground">
            {m.routines_run_again_blocked()} · {gate.line} ·{' '}
            <Button variant="link" className="h-auto p-0 text-xs" onClick={gate.fix}>
              {gate.action}
            </Button>
          </p>
        ) : null}
        {runs.isPending ? (
          <Skeleton className="h-16 rounded-2xl" />
        ) : (runs.data?.items ?? []).length === 0 ? (
          <Empty className="rounded-2xl border border-solid border-border p-6">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Clock aria-hidden />
              </EmptyMedia>
              <EmptyTitle>{m.routines_runs_empty()}</EmptyTitle>
            </EmptyHeader>
          </Empty>
        ) : (
          <ItemGroup className={LIST_FRAME}>
            {(runs.data?.items ?? []).map((run, i) => (
              <div key={run.id}>
                {i > 0 ? <ItemSeparator className={LIST_SEPARATOR} /> : null}
                <RunRow
                  run={run}
                  timezone={timezone}
                  onOpen={navigate.session}
                  onAgain={actions.running || actions.blocked ? null : actions.runAgain}
                />
              </div>
            ))}
          </ItemGroup>
        )}
      </section>
      {actions.dialogs}
    </div>
  )
}

const STATUS: Record<
  RoutineRunOut['status'],
  { icon: typeof Check | null; label: () => string; className: string }
> = {
  queued: { icon: Clock, label: m.routines_status_queued, className: 'text-muted-foreground' },
  running: { icon: null, label: m.routines_status_running, className: '' },
  quiet: {
    icon: CircleDashed,
    label: m.routines_status_quiet,
    className: 'text-muted-foreground/60',
  },
  done: { icon: Check, label: m.routines_status_done, className: 'text-muted-foreground' },
  failed: { icon: CircleAlert, label: m.routines_status_failed, className: 'text-destructive' },
  skipped: {
    icon: CircleSlash,
    label: m.routines_status_skipped,
    className: 'text-muted-foreground',
  },
  missed: {
    icon: ClockFading,
    label: m.routines_status_missed,
    className: 'text-muted-foreground',
  },
}

/** Why a run did not run or finish, said of the past ("the previous run had not finished"). */
function reasonText(code: string | null): string | null {
  switch (code) {
    case 'agent.routine_off':
      return m.routines_reason_off()
    case 'agent.routine_daily_limit':
      return m.routines_reason_daily_limit()
    case 'agent.routine_running':
      return m.routines_reason_running()
    case 'ai.usage_limit_reached':
      return m.routines_reason_limit()
    case 'agent.busy':
      return m.routines_reason_busy()
    case 'ai.not_configured':
      return m.routines_reason_no_model()
    case 'agent.routine_time_limit':
      return m.routines_reason_time_limit()
    case 'agent.skill_unavailable':
      return m.routines_reason_skill_unavailable()
    case 'ai.model_not_found':
      // Its message names the model, which the run does not keep.
      return m.routines_reason_model_missing()
    case 'agent.interrupted':
    case null:
      return m.routines_reason_interrupted()
    default:
      // Any other error is a whole sentence of its own, not a clause: see notDoneText.
      return null
  }
}

/** "Did not run/finish: <reason>", or the error's own sentence after a plain lead-in. */
function notDoneText(kind: 'run' | 'finish', code: string | null): string {
  const reason = reasonText(code)
  if (reason !== null) {
    return kind === 'run' ? m.routines_not_run({ reason }) : m.routines_not_finished({ reason })
  }
  const error = errorText(code ?? '')
  return kind === 'run'
    ? m.routines_not_run_error({ error })
    : m.routines_not_finished_error({ error })
}

function IconTip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex" />}>{children}</TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

/** Runs on events that did not get to tell anything can be run again on the same events. */
const AGAIN: ReadonlySet<RoutineRunOut['status']> = new Set(['failed', 'skipped', 'quiet'])

function RunRow({
  run,
  timezone,
  onOpen,
  onAgain,
}: {
  run: RoutineRunOut
  timezone: string | undefined
  onOpen: (sessionId: string) => void
  /** null while a run is starting. */
  onAgain: ((run: RoutineRunOut) => void) | null
}) {
  const status = STATUS[run.status]
  const Icon = status.icon
  const when = wallTime(run.scheduled_for, timezone)
  const what = run.trigger?.length ? triggerCount(run.trigger) : null
  const title = [when, what, run.manual ? m.routines_run_manual() : null]
    .filter(Boolean)
    .join(' · ')
  const again = run.trigger?.length && AGAIN.has(run.status)
  // Why it did not run or finish; what Sem answered otherwise. A failed run says why even when
  // Sem had answered part of it: what it said is in its conversation.
  const detail =
    run.status === 'skipped'
      ? notDoneText('run', run.reason)
      : run.status === 'failed'
        ? notDoneText('finish', run.reason)
        : run.status === 'missed'
          ? status.label()
          : run.status === 'quiet'
            ? [status.label(), ...(run.trigger ?? []).map(triggerItemText)].join(' · ')
            : run.status === 'queued'
              ? (run.trigger ?? []).map(triggerItemText).join(m.routines_list_separator())
              : run.summary
  return (
    <Item className={run.session_id ? LIST_ROW : LIST_ROW_BASE}>
      <ItemMedia>
        {Icon ? (
          <IconTip label={status.label()}>
            <Icon aria-label={status.label()} className={cn('size-4', status.className)} />
          </IconTip>
        ) : (
          <Spinner aria-label={status.label()} className="size-4 text-muted-foreground" />
        )}
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className={cn('w-full', run.status === 'quiet' && 'text-muted-foreground')}>
          {run.session_id ? (
            <button type="button" className={LIST_ROW_LINK} onClick={() => onOpen(run.session_id!)}>
              {title}
            </button>
          ) : (
            <span className="truncate">{title}</span>
          )}
          {run.unread ? <UnreadDot label={m.routines_unread()} /> : null}
        </ItemTitle>
        {detail ? <ItemDescription className="line-clamp-1">{detail}</ItemDescription> : null}
        {run.skipped.length ? (
          <ItemDescription className="line-clamp-1">
            {m.routines_skipped({
              actions: run.skipped.map(capabilityTitle).join(m.routines_list_separator()),
            })}
          </ItemDescription>
        ) : null}
      </ItemContent>
      {again ? (
        <ItemActions className="relative z-10">
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={m.routines_run_again()}
                  disabled={!onAgain}
                  onClick={() => onAgain?.(run)}
                />
              }
            >
              <RotateCcw aria-hidden />
            </TooltipTrigger>
            <TooltipContent>{m.routines_run_again()}</TooltipContent>
          </Tooltip>
        </ItemActions>
      ) : null}
    </Item>
  )
}
