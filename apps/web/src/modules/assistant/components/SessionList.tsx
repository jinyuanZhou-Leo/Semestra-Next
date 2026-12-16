import type { AgentSessionDetail, AgentSessionOut } from '@semestra/api-client'
import {
  agentSessionDeleteMutation,
  agentSessionGetQueryKey,
  agentSessionListOptions,
  agentSessionUpdateMutation,
} from '@semestra/api-client/react-query'
import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { differenceInCalendarDays } from 'date-fns'
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  CalendarClock,
  MessageCircleDashed,
  MessagesSquare,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  SearchX,
  Trash2,
} from 'lucide-react'
import { useId, useState } from 'react'
import { invalidateOperations } from '@/app/api'
import { markUpToDate, requestIdOf, withRequestId } from '@/app/own-requests'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { type DialogTargetProps, useDialogTarget } from '@/lib/dialog-target'
import { toastError } from '@/lib/errors'
import { formatDate } from '@/lib/format'
import { cn } from '@/lib/utils'
import { SearchInput } from '@/components/SearchInput'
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
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/tooltip'
import { prepareOnIntent } from '../session'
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

/**
 * After the title of an archived conversation that is open: it is no longer in the list, so the
 * title says where it is (M12 §6.1).
 */
export function ArchivedMark() {
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="flex shrink-0" />}>
        <Archive aria-hidden className="size-3.5 text-muted-foreground" />
        <span className="sr-only">{m.assistant_archived()}</span>
      </TooltipTrigger>
      <TooltipContent>{m.assistant_archived()}</TooltipContent>
    </Tooltip>
  )
}

/** A routine's run is named by its routine and the day it ran in the Program: "Morning plan · Dec 1". */
export function sessionTitle(session: Pick<AgentSessionOut, 'title' | 'routine'>): string {
  const title = session.title || m.assistant_untitled()
  return session.routine ? `${title} · ${formatDate(session.routine.day, { short: true })}` : title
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
    ...withRequestId(agentSessionUpdateMutation()),
    onSuccess: (updated, variables) => {
      sessionUpdated(queryClient, updated, requestIdOf(variables))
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
function sessionUpdated(queryClient: QueryClient, session: AgentSessionOut, requestId?: string) {
  const key = agentSessionGetQueryKey({ path: { id: session.id } })
  queryClient.setQueryData<AgentSessionDetail>(key, (detail) => detail && { ...detail, session })
  // The change's own event (other tabs read the conversation again on it) must not do that here.
  markUpToDate(queryClient, requestId, { queryKey: key, exact: true })
  void invalidateOperations(queryClient, ['agentSessionList'])
}

/** The rename, pin, archive and delete actions on conversations, with their dialogs. */
export function useSessionEditing(onDeleted?: (id: string) => void) {
  const queryClient = useQueryClient()
  const renaming = useDialogTarget<AgentSessionOut>()
  const deleting = useDialogTarget<AgentSessionOut>()
  const update = useMutation({
    ...withRequestId(agentSessionUpdateMutation()),
    onSuccess: (updated, variables) => sessionUpdated(queryClient, updated, requestIdOf(variables)),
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
    /** Archived, it moves to the archived conversations, unpinned; an open one stays open. */
    toggleArchive: (session: AgentSessionOut) =>
      update.mutate({ path: { id: session.id }, body: { archived: !session.archived_at } }),
    remove: deleting.show,
    dialogs,
  }
}

export type SessionEditing = ReturnType<typeof useSessionEditing>

/**
 * Rename, pin, archive and delete, as items of a conversation's ⋯ menu. A routine's run is not
 * among the conversations (it is opened from its routine), so it is neither pinned nor archived;
 * an archived conversation is not pinned (archiving unpins it), so it has no pin either.
 */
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
      {session.routine || session.archived_at ? null : (
        <DropdownMenuItem onClick={() => editing.togglePin(session)}>
          {session.pinned ? <PinOff aria-hidden /> : <Pin aria-hidden />}
          {session.pinned ? m.assistant_unpin() : m.assistant_pin()}
        </DropdownMenuItem>
      )}
      {session.routine ? null : (
        <DropdownMenuItem onClick={() => editing.toggleArchive(session)}>
          {session.archived_at ? <ArchiveRestore aria-hidden /> : <Archive aria-hidden />}
          {session.archived_at ? m.assistant_unarchive() : m.assistant_archive()}
        </DropdownMenuItem>
      )}
      <DropdownMenuSeparator />
      <DropdownMenuItem variant="destructive" onClick={() => editing.remove(session)}>
        <Trash2 aria-hidden />
        {m.common_delete()}
      </DropdownMenuItem>
    </>
  )
}

/**
 * The conversations a list shows: the user's own, or the archived ones, with a title search.
 * Switching between them starts the search over.
 */
export function useConversationList() {
  const [query, setQuery] = useState('')
  const [archived, setArchived] = useState(false)
  const list = useQuery({
    ...agentSessionListOptions({
      query: { query: query.trim() || undefined, archived: archived || undefined, limit: 100 },
    }),
    // While a new search loads the last results stay, but not those of the other list.
    placeholderData: (previous, previousQuery) =>
      !!previousQuery?.queryKey[0].query?.archived === archived ? previous : undefined,
  })
  return {
    query,
    setQuery,
    archived,
    showArchived: (next: boolean) => {
      setArchived(next)
      setQuery('')
    },
    list,
    groups: groupSessions(list.data?.items ?? []),
  }
}

/** Above the archived conversations: their name, and the way back to the others. */
export function ArchivedHeader({ onBack }: { onBack: () => void }) {
  return (
    <div className="flex h-8 items-center gap-1">
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={m.assistant_archived_back()}
              onClick={onBack}
            />
          }
        >
          <ArrowLeft />
        </TooltipTrigger>
        <TooltipContent>{m.assistant_archived_back()}</TooltipContent>
      </Tooltip>
      <h3 className="truncate text-sm font-medium">{m.assistant_archived()}</h3>
    </div>
  )
}

/**
 * Past conversations: search, pinned first, then grouped by day; each can be renamed, pinned,
 * archived or deleted, and the archived ones are a list of their own. Used by the panel's history
 * menu and, on a narrow page, the page's History button.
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
  /** Opens the routines page (M12 自动任务), listed above the search. */
  onRoutines?: () => void
  className?: string
}) {
  const queryClient = useQueryClient()
  const editing = useSessionEditing(onDeleted)
  const { query, setQuery, archived, showArchived, list, groups } = useConversationList()

  return (
    <div className={cn('flex min-h-0 flex-col gap-2', className)}>
      {onRoutines ? (
        <Button variant="ghost" size="sm" className="justify-start" onClick={onRoutines}>
          <CalendarClock aria-hidden className="text-muted-foreground" />
          {m.routines_title()}
        </Button>
      ) : null}
      {archived ? <ArchivedHeader onBack={() => showArchived(false)} /> : null}
      <SearchInput label={m.assistant_history_search()} value={query} onValueChange={setQuery} />
      <nav
        aria-label={archived ? m.assistant_archived() : m.assistant_history()}
        className="min-h-0 flex-1 space-y-3 overflow-y-auto"
      >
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
                  {archived ? <Archive aria-hidden /> : <MessagesSquare aria-hidden />}
                </EmptyMedia>
                <EmptyTitle>
                  {archived ? m.assistant_archived_empty() : m.assistant_history_empty()}
                </EmptyTitle>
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
                        {...prepareOnIntent(queryClient, session.id)}
                        onClick={() => onSelect(session.id)}
                      >
                        {session.temporary ? <TemporaryMark /> : null}
                        {sessionTitle(session)}
                      </button>
                    </ItemContent>
                    <ItemActions>
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          render={
                            <Button
                              variant="ghost"
                              size="icon-xs"
                              className="opacity-0 group-hover/session:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100 [@media(hover:none)]:opacity-100"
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
      {archived ? null : (
        <Button
          variant="ghost"
          size="sm"
          className="justify-start"
          onClick={() => showArchived(true)}
        >
          <Archive aria-hidden className="text-muted-foreground" />
          {m.assistant_archived()}
        </Button>
      )}
      {editing.dialogs}
    </div>
  )
}
