import {
  DndContext,
  type DragEndEvent,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from '@dnd-kit/core'
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import type { Course, TaskCounts, TaskList } from '@semestra/api-client'
import type { LucideIcon } from 'lucide-react'
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  GripVertical,
  List,
  MoreHorizontal,
  Plus,
} from 'lucide-react'
import { type CSSProperties, type ReactNode, useState } from 'react'
import { useUiPref } from '@/app/ui-pref'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { useDialogTarget } from '@/lib/dialog-target'
import { PAGE_HEADING } from '@/lib/page'
import { courseColor, courseLabel } from '@/modules/academics/color'
import { useTerms } from '@/modules/academics/queries'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Checkbox } from '@/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/ui/collapsible'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/ui/dropdown-menu'
import { Field, FieldLabel } from '@/ui/field'
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
} from '@/ui/sidebar'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/tooltip'
import type { TaskActions } from '../actions'
import { DEFAULT_SELECTION_PREF, TASK_SELECTION_PREF } from '../queries'
import {
  INBOX,
  type ListGroup,
  type Selection,
  SMART_VIEWS,
  groupLists,
  parseSelection,
  selectionKey,
} from '../types'
import { ListDialog } from '../on-demand'
import { OnDemand } from '@/components/OnDemand'

/** Which list a tasks page shows, remembered per Program, term or course. */
export function useTaskSelection(scopeId: string) {
  const [pref, setPref, loaded] = useUiPref(TASK_SELECTION_PREF, DEFAULT_SELECTION_PREF, {
    scope: scopeId,
    displayOnly: true,
  })
  const selection = parseSelection(pref)
  return [selection, (next: Selection) => setPref(selectionKey(next)), loaded] as const
}

/**
 * The list groups a page shows: on a term's page its own lists and the Program-wide ones; on the
 * Program's page every term's, under the term's name.
 */
function useListGroups(
  programId: string,
  termId: string | undefined,
  lists: readonly TaskList[],
): { groups: ListGroup[]; label: (group: ListGroup) => string | undefined } {
  const terms = useTerms(programId).data?.items ?? []
  // A term not loaded yet still gets its group (unlabelled until it is), so no list drops out.
  const termIds = termId
    ? [termId]
    : [...new Set([...terms.map((t) => t.id), ...lists.flatMap((l) => l.term_id ?? [])])]
  const groups = groupLists(lists, termIds)
  // One group needs no heading.
  const label = (group: ListGroup) =>
    groups.length < 2
      ? undefined
      : group.termId === null
        ? m.tasks_lists_all_terms()
        : terms.find((t) => t.id === group.termId)?.name
  return { groups, label }
}

/** New list, rename and delete, with their dialogs; shared by the lists column and the title menu. */
function useListEditing({
  programId,
  termId,
  selection,
  onSelect,
  actions,
}: {
  programId: string
  termId?: string
  selection: Selection
  onSelect: (selection: Selection) => void
  actions: TaskActions
}) {
  const creating = useDialogTarget<true>()
  const renaming = useDialogTarget<TaskList>()
  const deleting = useDialogTarget<TaskList>()
  const [alsoTasks, setAlsoTasks] = useState(false)
  const renamingList = renaming.target
  const dialogs = (
    <>
      {creating.target ? (
        <OnDemand open={creating.open} onFailed={creating.close}>
          <ListDialog
            {...creating.props}
            title={m.tasks_list_new()}
            submitLabel={m.tasks_list_create()}
            canChooseLevel={Boolean(termId)}
            onSubmit={async ({ name, termLevel }) => {
              const created = await actions.createList(programId, {
                name,
                term_id: termId && termLevel ? termId : null,
              })
              if (created) onSelect({ kind: 'list', listId: created.id })
              return created
            }}
          />
        </OnDemand>
      ) : null}
      {renamingList ? (
        <OnDemand open={renaming.open} onFailed={renaming.close}>
          <ListDialog
            {...renaming.props}
            title={m.tasks_list_rename()}
            initialName={renamingList.name}
            onSubmit={({ name }) => actions.renameList(renamingList.id, name)}
          />
        </OnDemand>
      ) : null}
      <ConfirmDialog
        {...deleting.props}
        title={m.tasks_list_delete_title()}
        description={m.tasks_list_delete_description({ name: deleting.target?.name ?? '' })}
        extra={
          <Field orientation="horizontal">
            <Checkbox id="also-tasks" checked={alsoTasks} onCheckedChange={setAlsoTasks} />
            <FieldLabel htmlFor="also-tasks">{m.tasks_list_delete_tasks()}</FieldLabel>
          </Field>
        }
        confirmLabel={m.common_delete()}
        onConfirm={() => {
          const list = deleting.target
          deleting.close()
          if (!list) return
          if (selection.kind === 'list' && selection.listId === list.id) {
            onSelect({ kind: 'smart', view: 'all' })
          }
          void actions.deleteList(list.id, alsoTasks)
        }}
      />
    </>
  )
  return {
    create: () => creating.show(true),
    rename: renaming.show,
    remove: (list: TaskList) => {
      setAlsoTasks(false)
      deleting.show(list)
    },
    dialogs,
  }
}

/** Moves one list within its group; the other lists keep their order after it. */
function reorder(
  actions: TaskActions,
  programId: string,
  lists: readonly TaskList[],
  ids: string[],
  from: number,
  to: number,
) {
  const rest = lists.filter((l) => !ids.includes(l.id)).map((l) => l.id)
  void actions.reorderLists(programId, [...arrayMove(ids, from, to), ...rest])
}

function smartCount(counts: TaskCounts | undefined, view: string): number | undefined {
  if (view === 'today') return counts?.today
  if (view === 'scheduled') return counts?.scheduled
  if (view === 'all') return counts?.all
  if (view === 'flagged') return counts?.flagged
  return undefined
}

function ListEntry({
  icon: Icon,
  dot,
  label,
  count,
  active,
  muted,
  hasAction,
  onClick,
}: {
  icon?: LucideIcon
  dot?: string
  label: string
  count?: number
  active?: boolean
  muted?: boolean
  /** The count makes room for the entry's ⋯ button while it shows. */
  hasAction?: boolean
  onClick: () => void
}) {
  return (
    <SidebarMenuButton
      isActive={active}
      aria-current={active ? 'true' : undefined}
      className={cn(muted && 'text-muted-foreground')}
      onClick={onClick}
    >
      {Icon ? <Icon aria-hidden className="text-muted-foreground!" /> : null}
      {dot ? (
        <span aria-hidden className="flex size-4 shrink-0 items-center justify-center">
          <span className="size-2 rounded-full" style={{ backgroundColor: dot }} />
        </span>
      ) : null}
      <span className="min-w-0 flex-1 truncate text-left">{label}</span>
      {count ? (
        <span
          className={cn(
            'text-xs text-muted-foreground tabular-nums',
            hasAction && 'group-focus-within/menu-item:invisible group-hover/menu-item:invisible',
          )}
        >
          {count}
        </span>
      ) : null}
    </SidebarMenuButton>
  )
}

function SortableListEntry({
  list,
  active,
  count,
  onSelect,
  onRename,
  onDelete,
}: {
  list: TaskList
  active: boolean
  count: number
  onSelect: () => void
  onRename: () => void
  onDelete: () => void
}) {
  const {
    attributes,
    listeners: dragListeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: list.id })
  return (
    <SidebarMenuItem
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(isDragging && 'z-10 rounded-xl bg-background shadow-md')}
    >
      <ListEntry
        icon={List}
        label={list.name}
        count={count}
        active={active}
        hasAction
        onClick={onSelect}
      />
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              ref={setActivatorNodeRef}
              type="button"
              aria-label={m.tasks_list_move({ name: list.name })}
              className="absolute top-1.5 left-2 flex size-5 cursor-grab touch-none items-center justify-center rounded-md bg-sidebar-accent text-muted-foreground opacity-0 outline-hidden group-hover/menu-item:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-sidebar-ring active:cursor-grabbing [&>svg]:size-4"
              {...attributes}
              {...dragListeners}
            />
          }
        >
          <GripVertical aria-hidden />
        </TooltipTrigger>
        <TooltipContent side="right">{m.tasks_drag()}</TooltipContent>
      </Tooltip>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <SidebarMenuAction
              showOnHover
              className="aria-expanded:bg-muted"
              aria-label={m.tasks_list_menu({ name: list.name })}
            />
          }
        >
          <MoreHorizontal aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent side="right" align="start">
          <DropdownMenuItem onClick={onRename}>{m.tasks_list_rename()}</DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onClick={onDelete}>
            {m.common_delete()}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </SidebarMenuItem>
  )
}

/**
 * The lists of a Program's or term's tasks page, in a column of the page (M05 §5.1): smart lists,
 * Unsorted, the user's lists (draggable into a new order) and, folded, the courses. The page
 * hides it where it has no room and makes its title a menu of the lists instead.
 */
export function TaskListsColumn({
  programId,
  termId,
  selection,
  onSelect,
  counts,
  lists,
  courses,
  actions,
  className,
}: {
  programId: string
  termId?: string
  selection: Selection
  onSelect: (selection: Selection) => void
  counts: TaskCounts | undefined
  lists: readonly TaskList[]
  courses: readonly Course[]
  actions: TaskActions
  className?: string
}) {
  const [coursesOpen, setCoursesOpen] = useUiPref('tasks.sidebar_courses_open', false)
  const editing = useListEditing({ programId, termId, selection, onSelect, actions })
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )
  const { groups, label } = useListGroups(programId, termId, lists)
  const active = selectionKey(selection)

  const onDragEnd =
    (ids: string[]) =>
    ({ active: dragged, over }: DragEndEvent) => {
      if (!over || dragged.id === over.id) return
      const from = ids.indexOf(String(dragged.id))
      const to = ids.indexOf(String(over.id))
      if (from >= 0 && to >= 0) reorder(actions, programId, lists, ids, from, to)
    }

  return (
    <>
      {/* The app shell's sidebar provider serves this one too (as in shadcn's sidebar-09). */}
      <Sidebar
        collapsible="none"
        className={cn(
          'h-auto max-h-[calc(100dvh-8rem)] flex-none bg-transparent text-foreground',
          className,
        )}
        // As wide as a page's side column (PAGE_SIDE).
        style={{ '--sidebar-width': 'var(--spacing-page-side)' } as CSSProperties}
      >
        <nav aria-label={m.tasks_lists()} className="flex min-h-0 flex-1 flex-col">
          <SidebarContent className="gap-0">
            <SidebarGroup className="px-0 pt-0">
              <SidebarMenu>
                {SMART_VIEWS.map((v) => (
                  <SidebarMenuItem key={v.view}>
                    <ListEntry
                      icon={v.icon}
                      label={v.title()}
                      count={smartCount(counts, v.view)}
                      active={active === v.view}
                      onClick={() => onSelect({ kind: 'smart', view: v.view })}
                    />
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroup>
            <SidebarGroup className="px-0">
              <SidebarMenu>
                <SidebarMenuItem>
                  <ListEntry
                    icon={INBOX.icon}
                    label={INBOX.title()}
                    count={counts?.inbox}
                    active={active === 'inbox'}
                    onClick={() => onSelect({ kind: 'inbox' })}
                  />
                </SidebarMenuItem>
              </SidebarMenu>
            </SidebarGroup>
            {groups.map((group) => {
              const ids = group.lists.map((l) => l.id)
              const heading = label(group)
              return (
                <SidebarGroup key={group.termId ?? 'program'} className="px-0">
                  {heading ? <SidebarGroupLabel>{heading}</SidebarGroupLabel> : null}
                  <DndContext
                    sensors={sensors}
                    collisionDetection={closestCenter}
                    onDragEnd={onDragEnd(ids)}
                  >
                    <SortableContext items={ids} strategy={verticalListSortingStrategy}>
                      <SidebarMenu>
                        {group.lists.map((list) => (
                          <SortableListEntry
                            key={list.id}
                            list={list}
                            active={active === `list:${list.id}`}
                            count={counts?.lists[list.id] ?? 0}
                            onSelect={() => onSelect({ kind: 'list', listId: list.id })}
                            onRename={() => editing.rename(list)}
                            onDelete={() => editing.remove(list)}
                          />
                        ))}
                      </SidebarMenu>
                    </SortableContext>
                  </DndContext>
                </SidebarGroup>
              )
            })}
            <SidebarGroup className="px-0 pt-0">
              <SidebarMenu>
                <SidebarMenuItem>
                  <ListEntry
                    icon={Plus}
                    label={m.tasks_list_new()}
                    muted
                    onClick={editing.create}
                  />
                </SidebarMenuItem>
              </SidebarMenu>
            </SidebarGroup>
            {courses.length > 0 ? (
              <Collapsible
                open={coursesOpen}
                onOpenChange={setCoursesOpen}
                className="group/collapsible"
              >
                <SidebarGroup className="px-0">
                  <SidebarGroupLabel
                    render={<CollapsibleTrigger />}
                    className="w-full cursor-pointer gap-1 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
                  >
                    <ChevronRight
                      aria-hidden
                      className="transition-transform group-data-open/collapsible:rotate-90 motion-reduce:transition-none"
                    />
                    {m.tasks_by_course()}
                  </SidebarGroupLabel>
                  <CollapsibleContent>
                    <SidebarMenu>
                      {courses.map((c) => (
                        <SidebarMenuItem key={c.id}>
                          <ListEntry
                            dot={courseColor(c)}
                            label={courseLabel(c)}
                            count={counts?.courses[c.id]}
                            active={active === `course:${c.id}`}
                            onClick={() => onSelect({ kind: 'course', courseId: c.id })}
                          />
                        </SidebarMenuItem>
                      ))}
                    </SidebarMenu>
                  </CollapsibleContent>
                </SidebarGroup>
              </Collapsible>
            ) : null}
          </SidebarContent>
        </nav>
      </Sidebar>
      {editing.dialogs}
    </>
  )
}

function MenuEntry({ lead, label, count }: { lead: ReactNode; label: string; count?: number }) {
  return (
    <>
      {lead}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {count ? <span className="text-xs text-muted-foreground tabular-nums">{count}</span> : null}
    </>
  )
}

/**
 * The page title as a menu of the lists, where the page has no room for the lists column; the
 * list shown also gets rename, move and delete.
 */
export function TasksViewMenu({
  programId,
  termId,
  title,
  selection,
  onSelect,
  counts,
  lists,
  courses,
  actions,
}: {
  programId: string
  termId?: string
  title: string | undefined
  selection: Selection
  onSelect: (selection: Selection) => void
  counts: TaskCounts | undefined
  lists: readonly TaskList[]
  courses: readonly Course[]
  actions: TaskActions
}) {
  const editing = useListEditing({ programId, termId, selection, onSelect, actions })
  const { groups, label } = useListGroups(programId, termId, lists)
  const currentGroup =
    selection.kind === 'list'
      ? groups.find((g) => g.lists.some((l) => l.id === selection.listId))
      : undefined
  // Moving up and down stays within the list's group.
  const ids = currentGroup?.lists.map((l) => l.id) ?? []
  const current = currentGroup?.lists.find(
    (l) => selection.kind === 'list' && l.id === selection.listId,
  )
  const at = current ? ids.indexOf(current.id) : -1

  return (
    <div className="flex min-w-0 items-center gap-0.5">
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button variant="ghost" className="-ml-2 h-auto min-w-0 gap-1 px-2 py-1" />}
        >
          <h2 className={cn(PAGE_HEADING, 'truncate')}>{title}</h2>
          <ChevronDown aria-hidden className="text-muted-foreground" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-60">
          <DropdownMenuRadioGroup
            value={selectionKey(selection)}
            onValueChange={(value) => onSelect(parseSelection(String(value)))}
          >
            {SMART_VIEWS.map((v) => (
              <DropdownMenuRadioItem key={v.view} value={v.view}>
                <MenuEntry
                  lead={<v.icon aria-hidden />}
                  label={v.title()}
                  count={smartCount(counts, v.view)}
                />
              </DropdownMenuRadioItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuRadioItem value="inbox">
              <MenuEntry
                lead={<INBOX.icon aria-hidden />}
                label={INBOX.title()}
                count={counts?.inbox}
              />
            </DropdownMenuRadioItem>
            {groups.map((group) => {
              const heading = label(group)
              return (
                <DropdownMenuGroup key={group.termId ?? 'program'}>
                  {heading ? <DropdownMenuLabel>{heading}</DropdownMenuLabel> : null}
                  {group.lists.map((list) => (
                    <DropdownMenuRadioItem key={list.id} value={`list:${list.id}`}>
                      <MenuEntry
                        lead={<List aria-hidden />}
                        label={list.name}
                        count={counts?.lists[list.id]}
                      />
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuGroup>
              )
            })}
            {courses.length > 0 ? (
              <DropdownMenuGroup>
                <DropdownMenuSeparator />
                <DropdownMenuLabel>{m.tasks_by_course()}</DropdownMenuLabel>
                {courses.map((c) => (
                  <DropdownMenuRadioItem key={c.id} value={`course:${c.id}`}>
                    <MenuEntry
                      lead={
                        <span
                          aria-hidden
                          className="flex size-4 shrink-0 items-center justify-center"
                        >
                          <span
                            className="size-2 rounded-full"
                            style={{ backgroundColor: courseColor(c) }}
                          />
                        </span>
                      }
                      label={courseLabel(c)}
                      count={counts?.courses[c.id]}
                    />
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuGroup>
            ) : null}
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={editing.create}>
            <Plus aria-hidden />
            {m.tasks_list_new()}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {current ? (
        <DropdownMenu>
          <Tooltip>
            <TooltipTrigger
              render={
                <DropdownMenuTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={m.tasks_list_menu({ name: current.name })}
                    />
                  }
                />
              }
            >
              <MoreHorizontal aria-hidden />
            </TooltipTrigger>
            <TooltipContent>{m.tasks_list_menu({ name: current.name })}</TooltipContent>
          </Tooltip>
          <DropdownMenuContent align="start">
            <DropdownMenuItem onClick={() => editing.rename(current)}>
              {m.tasks_list_rename()}
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={at <= 0}
              onClick={() => reorder(actions, programId, lists, ids, at, at - 1)}
            >
              <ArrowUp aria-hidden />
              {m.tasks_list_move_up()}
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={at >= ids.length - 1}
              onClick={() => reorder(actions, programId, lists, ids, at, at + 1)}
            >
              <ArrowDown aria-hidden />
              {m.tasks_list_move_down()}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={() => editing.remove(current)}>
              {m.common_delete()}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      {editing.dialogs}
    </div>
  )
}
