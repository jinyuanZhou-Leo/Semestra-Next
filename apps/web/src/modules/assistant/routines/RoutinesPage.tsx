import type { RoutineOut, RoutineRunOut } from '@semestra/api-client'
import {
  agentRoutineDeleteMutation,
  agentRoutineGetOptions,
  agentRoutineListOptions,
  agentRoutineRunListOptions,
  agentRoutineRunNowMutation,
  agentRoutineUpdateMutation,
} from '@semestra/api-client/react-query'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  CalendarClock,
  Check,
  ChevronRight,
  CircleAlert,
  CircleSlash,
  Clock,
  Pencil,
  Play,
  Plus,
  Timer,
  Trash2,
} from 'lucide-react'
import { type ReactNode, useEffect, useEffectEvent, useState } from 'react'
import { invalidateOperations } from '@/app/api'
import { ShellToolbar } from '@/app/host/ShellToolbar'
import { RowMenu } from '@/app/settings/SettingsTable'
import { AiRequired, useAiGate } from '@/components/AiRequired'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { useDialogTarget } from '@/lib/dialog-target'
import { errorText, toastError } from '@/lib/errors'
import { cn } from '@/lib/utils'
import { useProgram } from '@/modules/academics/queries'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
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
import { segments } from '../prompt'
import { routineSaved } from './queries'
import { RoutineDialog } from './RoutineDialog'
import { scheduleText, wallTime } from './schedule'

type Navigate = {
  /** A conversation, or null for a new one. */
  session: (id: string | null) => void
  /** A routine, or null for the list. */
  routine: (id: string | null) => void
}

/**
 * The routines of a Program (M12 定时任务) on the assistant page: the list, or one routine with
 * its prompt and runs. The conversations stay in the column on the left, as on the chat page.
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
  const routine = useQuery({
    ...agentRoutineGetOptions({ path: { id: routineId ?? '' } }),
    enabled: routineId !== null,
  }).data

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
              <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate px-1.5">{routine?.title}</span>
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
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pb-8">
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
  const [started, setStarted] = useState<{ routineId: string; runId: string } | null>(null)
  const edit = useDialogTarget<RoutineOut | null>()
  const deleting = useDialogTarget<RoutineOut>()
  const update = useMutation({
    ...agentRoutineUpdateMutation(),
    onSuccess: (saved) => routineSaved(queryClient, saved),
    onError: toastError,
  })
  const runNow = useMutation({
    ...agentRoutineRunNowMutation(),
    onSuccess: (result, { path }) => {
      setStarted({ routineId: path.id, runId: result.run_id })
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
      <RoutineDialog
        programId={programId}
        routine={edit.target}
        onSaved={(saved) => edit.target === null && on.created?.(saved)}
        {...edit.props}
      />
      <ConfirmDialog
        {...deleting.props}
        title={m.routines_delete_title()}
        description={m.routines_delete_description()}
        confirmLabel={m.routines_delete()}
        pending={remove.isPending}
        onConfirm={() => deleting.target && remove.mutate({ path: { id: deleting.target.id } })}
      />
    </>
  )
  return {
    dialogs,
    create: () => edit.show(null),
    edit: (routine: RoutineOut) => edit.show(routine),
    remove: (routine: RoutineOut) => deleting.show(routine),
    toggle: (routine: RoutineOut, enabled: boolean) =>
      update.mutate({ path: { id: routine.id }, body: { enabled } }),
    runNow: (routine: RoutineOut) => runNow.mutate({ path: { id: routine.id } }),
    running: runNow.isPending,
    // Nothing would answer now (no model, the monthly AI limit): said beside the detail's button.
    blocked: gate?.blocking ?? false,
  }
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

function MenuItems({ routine, actions }: { routine: RoutineOut; actions: Actions }) {
  return (
    <>
      <DropdownMenuItem onClick={() => actions.edit(routine)}>
        <Pencil aria-hidden />
        {m.routines_edit()}
      </DropdownMenuItem>
      <DropdownMenuItem
        disabled={actions.running || actions.blocked}
        onClick={() => actions.runNow(routine)}
      >
        <Play aria-hidden />
        {m.routines_run_now()}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem variant="destructive" onClick={() => actions.remove(routine)}>
        <Trash2 aria-hidden />
        {m.routines_delete()}
      </DropdownMenuItem>
    </>
  )
}

/** "Every weekday at 08:00 · Next Dec 1 08:00", or "· Off". */
function whenText(routine: RoutineOut, timezone: string | undefined): string {
  const next = routine.enabled
    ? routine.next_run_at
      ? m.routines_next({ when: wallTime(routine.next_run_at, timezone) })
      : null
    : m.routines_off()
  return next ? `${scheduleText(routine.schedule)} · ${next}` : scheduleText(routine.schedule)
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
  const timezone = useProgram(programId).data?.timezone
  const actions = useRoutineActions(programId, {
    created: (r) => navigate.routine(r.id),
    started: navigate.session,
  })
  const items = list.data?.items ?? []

  if (list.isPending) {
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
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <CalendarClock aria-hidden />
            </EmptyMedia>
            <EmptyTitle>{m.routines_empty_title()}</EmptyTitle>
            <EmptyDescription>{m.routines_description()}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button onClick={actions.create}>
              <Plus aria-hidden />
              {m.routines_new_title()}
            </Button>
          </EmptyContent>
        </Empty>
      ) : (
        <>
          <div className="flex items-end justify-between gap-4">
            <p className="text-sm text-muted-foreground">{m.routines_description()}</p>
            <Button size="sm" className="shrink-0" onClick={actions.create}>
              <Plus aria-hidden />
              {m.routines_new()}
            </Button>
          </div>
          <ItemGroup className="gap-0 rounded-2xl border">
            {items.map((routine, i) => (
              <div key={routine.id}>
                {i > 0 ? <ItemSeparator className="my-0" /> : null}
                <Item className="relative hover:bg-muted/50">
                  <ItemMedia variant="icon">
                    <CalendarClock aria-hidden />
                  </ItemMedia>
                  <ItemContent className="min-w-0">
                    <ItemTitle className="w-full">
                      <button
                        type="button"
                        className="truncate rounded-sm text-left outline-none after:absolute after:inset-0 focus-visible:ring-3 focus-visible:ring-ring/30"
                        onClick={() => navigate.routine(routine.id)}
                      >
                        {routine.title}
                      </button>
                      {routine.unread > 0 ? <UnreadDot label={m.routines_unread()} /> : null}
                    </ItemTitle>
                    <ItemDescription className="truncate">
                      {whenText(routine, timezone)}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions className="relative z-10">
                    <Switch
                      checked={routine.enabled}
                      aria-label={m.routines_enabled({ title: routine.title })}
                      onCheckedChange={(on) => actions.toggle(routine, on)}
                    />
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
      {actions.dialogs}
    </div>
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
  const timezone = useProgram(programId).data?.timezone
  const actions = useRoutineActions(programId, {
    deleted: () => navigate.routine(null),
    started: navigate.session,
  })
  const routine = query.data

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
          <p className="text-sm text-muted-foreground">{whenText(routine, timezone)}</p>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Switch
            checked={routine.enabled}
            aria-label={m.routines_enabled({ title: routine.title })}
            onCheckedChange={(on) => actions.toggle(routine, on)}
          />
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
          <RowMenu label={m.routines_actions({ title: routine.title })}>
            <DropdownMenuItem onClick={() => actions.edit(routine)}>
              <Pencil aria-hidden />
              {m.routines_edit()}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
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
          <ItemGroup className="gap-0 rounded-2xl border">
            {(runs.data?.items ?? []).map((run, i) => (
              <div key={run.id}>
                {i > 0 ? <ItemSeparator className="my-0" /> : null}
                <RunRow run={run} timezone={timezone} onOpen={navigate.session} />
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
  running: { icon: null, label: m.routines_status_running, className: '' },
  done: { icon: Check, label: m.routines_status_done, className: 'text-muted-foreground' },
  waiting: { icon: Timer, label: m.routines_status_waiting, className: 'text-primary' },
  failed: { icon: CircleAlert, label: m.routines_status_failed, className: 'text-destructive' },
  skipped: {
    icon: CircleSlash,
    label: m.routines_status_skipped,
    className: 'text-muted-foreground',
  },
  missed: {
    icon: CircleSlash,
    label: m.routines_status_missed,
    className: 'text-muted-foreground',
  },
}

/** Why a run did not run or finish, said of the past ("the previous run had not finished"). */
function reasonText(code: string | null): string {
  switch (code) {
    case 'agent.routine_off':
      return m.routines_reason_off()
    case 'agent.routine_running':
      return m.routines_reason_running()
    case 'ai.usage_limit_reached':
      return m.routines_reason_limit()
    case 'agent.busy':
      return m.routines_reason_busy()
    case 'ai.not_configured':
      return m.routines_reason_no_model()
    case 'agent.interrupted':
    case null:
      return m.routines_reason_interrupted()
    default:
      return errorText(code)
  }
}

function IconTip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex" />}>{children}</TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

function RunRow({
  run,
  timezone,
  onOpen,
}: {
  run: RoutineRunOut
  timezone: string | undefined
  onOpen: (sessionId: string) => void
}) {
  const status = STATUS[run.status]
  const Icon = status.icon
  const when = wallTime(run.scheduled_for, timezone)
  const title = run.manual ? `${when} · ${m.routines_run_manual()}` : when
  // Why it did not run or finish; what Sem answered otherwise.
  const detail =
    run.status === 'skipped'
      ? m.routines_not_run({ reason: reasonText(run.reason) })
      : run.status === 'failed' && !run.summary
        ? m.routines_not_finished({ reason: reasonText(run.reason) })
        : run.status === 'missed'
          ? status.label()
          : run.summary
  return (
    <Item className={cn('relative', run.session_id && 'hover:bg-muted/50')}>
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
        <ItemTitle className="w-full">
          {run.session_id ? (
            <button
              type="button"
              className="truncate rounded-sm text-left outline-none after:absolute after:inset-0 focus-visible:ring-3 focus-visible:ring-ring/30"
              onClick={() => onOpen(run.session_id!)}
            >
              {title}
            </button>
          ) : (
            <span className="truncate">{title}</span>
          )}
          {run.unread ? <UnreadDot label={m.routines_unread()} /> : null}
        </ItemTitle>
        {detail ? <ItemDescription className="line-clamp-1">{detail}</ItemDescription> : null}
      </ItemContent>
    </Item>
  )
}
