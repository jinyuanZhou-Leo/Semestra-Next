import type { AgentSessionDetail, AgentSessionOut } from '@semestra/api-client'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/ui/input-group'
import { clearOnEscape, clearSearch } from '@/lib/search-input'
import {
  agentSessionDeleteMutation,
  agentSessionGetQueryKey,
  agentSessionListOptions,
  agentSessionUpdateMutation,
} from '@semestra/api-client/react-query'
import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { differenceInCalendarDays } from 'date-fns'
import {
  CalendarClock,
  MessageCircleDashed,
  MessagesSquare,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  SearchX,
  Trash2,
  X,
} from 'lucide-react'
import { useId, useState } from 'react'
import { invalidateOperations } from '@/app/api'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { type DialogTargetProps, useDialogTarget } from '@/lib/dialog-target'
import { toastError } from '@/lib/errors'
import { formatDate } from '@/lib/format'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/ui/dropdown-menu'
import { Empty, EmptyContent, EmptyHeader, EmptyMedia, EmptyTitle } from '@/ui/empty'
import { Input } from '@/ui/input'
import { Item, ItemActions, ItemContent, ItemGroup } from '@/ui/item'
import { Label } from '@/ui/label'
import { Skeleton } from '@/ui/skeleton'
import { panel } from '../store'

type Group = { id: string; title: string; items: AgentSessionOut[] }

/** Pinned first, then by when they were last used (M12 §6.1). */
export function groupSessions(items: readonly AgentSessionOut[], now = new Date()): Group[] {
  const groups: Group[] = [
    { id: 'pinned', title: m.assistant_history_pinned(), items: [] },
    { id: 'today', title: m.assistant_history_today(), items: [] },
    { id: 'yesterday', title: m.assistant_history_yesterday(), items: [] },
    { id: 'week', title: m.assistant_history_week(), items: [] },
    { id: 'earlier', title: m.assistant_history_earlier(), items: [] },
  ]
  for (const session of items) {
    const days = differenceInCalendarDays(now, new Date(session.updated_at))
    const index = session.pinned ? 0 : days <= 0 ? 1 : days === 1 ? 2 : days < 7 ? 3 : 4
    groups[index]?.items.push(session)
  }
  return groups.filter((g) => g.items.length > 0)
}

/** Before the title of a temporary conversation. */
export function TemporaryMark() {
  return (
    <>
      <MessageCircleDashed
        aria-hidden
        className="mr-1 inline size-3.5 align-[-2px] text-muted-foreground"
      />
      <span className="sr-only">{m.assistant_temporary_chat()}: </span>
    </>
  )
}

/** Before the title of a routine's run (M12 定时任务). */
export function RoutineMark() {
  return (
    <>
      <CalendarClock
        aria-hidden
        className="mr-1 inline size-3.5 align-[-2px] text-muted-foreground"
      />
      <span className="sr-only">{m.routines_title()}: </span>
    </>
  )
}

/** A routine's run is named by its routine and the day it ran: "Morning plan · Dec 1". */
export function sessionTitle(session: Pick<AgentSessionOut, 'title' | 'routine'>): string {
  const title = session.title || m.assistant_untitled()
  return session.routine
    ? `${title} · ${formatDate(session.routine.scheduled_for, { short: true })}`
    : title
}

function RenameDialog({
  session,
  open,
  onOpenChange,
  onOpenChangeComplete,
}: { session: AgentSessionOut | null } & DialogTargetProps) {
  const id = useId()
  const queryClient = useQueryClient()
  const [title, setTitle] = useState(session?.title ?? '')
  const update = useMutation({
    ...agentSessionUpdateMutation(),
    onSuccess: (updated) => {
      sessionUpdated(queryClient, updated)
      onOpenChange(false)
    },
    onError: toastError,
  })
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !update.isPending && onOpenChange(next)}
      onOpenChangeComplete={onOpenChangeComplete}
    >
      <DialogContent className="sm:max-w-sm">
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault()
            if (session && title.trim()) {
              update.mutate({ path: { id: session.id }, body: { title: title.trim() } })
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>{m.assistant_rename_title()}</DialogTitle>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor={`${id}-title`}>{m.assistant_rename_label()}</Label>
            <Input
              id={`${id}-title`}
              value={title}
              maxLength={200}
              onChange={(event) => setTitle(event.target.value)}
            />
          </div>
          <DialogFooter>
            <DialogClose
              render={<Button type="button" variant="outline" disabled={update.isPending} />}
            >
              {m.common_cancel()}
            </DialogClose>
            <Button type="submit" disabled={!title.trim() || update.isPending}>
              {m.common_save()}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/**
 * A renamed or pinned conversation: the list is read again, and an open conversation takes the
 * change in place. Reading the conversation again would drop an answer that is streaming in (the
 * server's copy does not hold it yet).
 */
function sessionUpdated(queryClient: QueryClient, session: AgentSessionOut) {
  queryClient.setQueryData<AgentSessionDetail>(
    agentSessionGetQueryKey({ path: { id: session.id } }),
    (detail) => detail && { ...detail, session },
  )
  void invalidateOperations(queryClient, ['agentSessionList'])
}

/** The rename, pin and delete actions on conversations, with their dialogs. */
export function useSessionEditing(onDeleted?: (id: string) => void) {
  const queryClient = useQueryClient()
  const renaming = useDialogTarget<AgentSessionOut>()
  const deleting = useDialogTarget<AgentSessionOut>()
  const update = useMutation({
    ...agentSessionUpdateMutation(),
    onSuccess: (updated) => sessionUpdated(queryClient, updated),
    onError: toastError,
  })
  const remove = useMutation({
    ...agentSessionDeleteMutation(),
    onSuccess: (_, variables) => {
      void invalidateOperations(queryClient, ['agentSessionList'])
      panel.forget(variables.path.id)
      onDeleted?.(variables.path.id)
      deleting.close()
    },
    onError: toastError,
  })
  const dialogs = (
    <>
      <RenameDialog
        key={renaming.target?.id ?? 'none'}
        session={renaming.target}
        {...renaming.props}
      />
      <ConfirmDialog
        {...deleting.props}
        title={m.assistant_delete_title()}
        description={m.assistant_delete_description({
          title: deleting.target ? sessionTitle(deleting.target) : '',
        })}
        confirmLabel={m.common_delete()}
        pending={remove.isPending}
        onConfirm={() => deleting.target && remove.mutate({ path: { id: deleting.target.id } })}
      />
    </>
  )
  return {
    rename: renaming.show,
    togglePin: (session: AgentSessionOut) =>
      update.mutate({ path: { id: session.id }, body: { pinned: !session.pinned } }),
    remove: deleting.show,
    dialogs,
  }
}

export type SessionEditing = ReturnType<typeof useSessionEditing>

/** Rename, pin and delete, as items of a conversation's ⋯ menu. */
export function SessionMenuItems({
  session,
  editing,
}: {
  session: AgentSessionOut
  editing: SessionEditing
}) {
  return (
    <>
      <DropdownMenuItem onClick={() => editing.rename(session)}>
        <Pencil aria-hidden />
        {m.assistant_rename()}
      </DropdownMenuItem>
      <DropdownMenuItem onClick={() => editing.togglePin(session)}>
        {session.pinned ? <PinOff aria-hidden /> : <Pin aria-hidden />}
        {session.pinned ? m.assistant_unpin() : m.assistant_pin()}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem variant="destructive" onClick={() => editing.remove(session)}>
        <Trash2 aria-hidden />
        {m.common_delete()}
      </DropdownMenuItem>
    </>
  )
}

/**
 * Past conversations: search, pinned first, then grouped by day; each can be renamed, pinned
 * or deleted. Used by the panel's history menu and, on a narrow page, the page's History button.
 */
export function SessionList({
  activeId,
  onSelect,
  onDeleted,
  onRoutines,
  className,
}: {
  activeId: string | null
  onSelect: (id: string) => void
  onDeleted?: (id: string) => void
  /** Opens the routines page (M12 定时任务), listed above the search. */
  onRoutines?: () => void
  className?: string
}) {
  const id = useId()
  const [query, setQuery] = useState('')
  const editing = useSessionEditing(onDeleted)
  const list = useQuery({
    ...agentSessionListOptions({ query: { query: query.trim() || undefined, limit: 100 } }),
    placeholderData: (previous) => previous,
  })
  const groups = groupSessions(list.data?.items ?? [])

  return (
    <div className={cn('flex min-h-0 flex-col gap-2', className)}>
      {onRoutines ? (
        <Button variant="ghost" size="sm" className="justify-start" onClick={onRoutines}>
          <CalendarClock aria-hidden className="text-muted-foreground" />
          {m.routines_title()}
        </Button>
      ) : null}
      <Label htmlFor={`${id}-search`} className="sr-only">
        {m.assistant_history_search()}
      </Label>
      <InputGroup>
        <InputGroupInput
          id={`${id}-search`}
          type="search"
          placeholder={m.assistant_history_search()}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={clearOnEscape(query, () => setQuery(''))}
        />
        <InputGroupAddon align="inline-end">
          {query ? (
            <InputGroupButton
              size="icon-xs"
              aria-label={m.common_search_clear()}
              onClick={(event) => clearSearch(event, () => setQuery(''))}
            >
              <X aria-hidden />
            </InputGroupButton>
          ) : null}
        </InputGroupAddon>
      </InputGroup>
      <nav aria-label={m.assistant_history()} className="min-h-0 flex-1 space-y-3 overflow-y-auto">
        {list.isPending ? (
          <div className="space-y-2">
            <Skeleton className="h-8" />
            <Skeleton className="h-8" />
          </div>
        ) : groups.length === 0 ? (
          query.trim() ? (
            <Empty className="border-0 p-4">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <SearchX aria-hidden />
                </EmptyMedia>
                <EmptyTitle>{m.assistant_history_no_match()}</EmptyTitle>
              </EmptyHeader>
              <EmptyContent>
                <Button variant="link" size="sm" onClick={() => setQuery('')}>
                  {m.common_clear_filters()}
                </Button>
              </EmptyContent>
            </Empty>
          ) : (
            <Empty className="border-0 p-4">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <MessagesSquare aria-hidden />
                </EmptyMedia>
                <EmptyTitle>{m.assistant_history_empty()}</EmptyTitle>
              </EmptyHeader>
            </Empty>
          )
        ) : (
          groups.map((group) => (
            <section key={group.id} aria-label={group.title}>
              <h3 className="px-2 pb-1 text-xs font-medium text-muted-foreground">{group.title}</h3>
              <ItemGroup className="gap-0.5">
                {group.items.map((session) => (
                  <Item
                    key={session.id}
                    size="xs"
                    variant={session.id === activeId ? 'muted' : 'default'}
                    className="group/session gap-1 rounded-lg p-0 pr-1 hover:bg-muted"
                  >
                    <ItemContent className="min-w-0">
                      <button
                        type="button"
                        aria-current={session.id === activeId ? 'true' : undefined}
                        className="truncate rounded-lg px-2 py-1.5 text-left text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/30"
                        onClick={() => onSelect(session.id)}
                      >
                        {session.temporary ? <TemporaryMark /> : null}
                        {session.routine ? <RoutineMark /> : null}
                        {sessionTitle(session)}
                      </button>
                    </ItemContent>
                    {session.routine?.unread ? (
                      <span className="size-1.5 shrink-0 rounded-full bg-primary">
                        <span className="sr-only">{m.routines_unread()}</span>
                      </span>
                    ) : null}
                    <ItemActions>
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          render={
                            <Button
                              variant="ghost"
                              size="icon-xs"
                              className="opacity-0 group-hover/session:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100"
                              aria-label={m.assistant_history_actions({
                                title: sessionTitle(session),
                              })}
                            />
                          }
                        >
                          <MoreHorizontal aria-hidden />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <SessionMenuItems session={session} editing={editing} />
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </ItemActions>
                  </Item>
                ))}
              </ItemGroup>
            </section>
          ))
        )}
      </nav>
      {editing.dialogs}
    </div>
  )
}
