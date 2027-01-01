import {
  DndContext,
  type DragEndEvent,
  type DragStartEvent,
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
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import type { Task } from '@semestra/api-client'
import { tasksItemGetOptions } from '@semestra/api-client/react-query'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { ArrowDownUp, ChevronRight, CircleCheck, ListChecks, Plus } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useLinkedNewTask, useLinkedTask } from '../linked'
import type { PageProps } from '@/app/extensions'
import { useHotkey } from '@/app/hotkeys'
import { useUiPref } from '@/app/ui-pref'
import { AsyncBoundary } from '@/components/AsyncBoundary'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { useDialogTarget } from '@/lib/dialog-target'
import { PAGE_HEADING, PAGE_TOOLBAR } from '@/lib/page'
import { cn } from '@/lib/utils'
import { termPath } from '@/modules/academics/paths'
import { useCourses } from '@/modules/academics/queries'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/ui/collapsible'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/ui/dropdown-menu'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/ui/empty'
import { SEGMENT, SEGMENTED } from '@/lib/segmented'
import { ToggleGroup, ToggleGroupItem } from '@/ui/toggle-group'
import { useTaskActions } from '../actions'
import { isCompleting } from '../completion'
import { NewTaskRow } from '../components/NewTaskRow'
import { PastedImports, usePastedImports } from '../components/pasted/PastedImports'
import { useTaskLinkQueries } from '../links'
import { type EditFocus, SortableTaskRow, TaskRow } from '../components/TaskRow'
import { TaskListsColumn, TasksViewMenu, useTaskSelection } from '../components/TaskLists'
import { type ScrollRequest, VirtualTaskList } from '../components/VirtualTaskList'
import { newTaskPlace } from '../new-task'
import { useUnsavedTask } from '../unsaved'
import { preloadTasksDialogs, TaskDetail } from '../on-demand'
import {
  useTaskTimezone,
  useProgramToday,
  useTaskCounts,
  useTaskLists,
  useTaskSettingsState,
  useTasks,
  DEFAULT_VIEW_PREF,
  DONE_PAGE,
  TASKS_PAGE,
  TASK_VIEW_PREF,
  openListQuery,
  taskScopeId,
  taskViewPrefScope,
} from '../queries'
import {
  INBOX,
  SMART_VIEWS,
  type Selection,
  type SortKey,
  SORT_KEYS,
  knownSelection,
  parseSelection,
  selectionKey,
} from '../types'
import { OnDemand } from '@/components/OnDemand'

const SORT_NAMES: Record<SortKey, () => string> = {
  manual: m.tasks_sort_manual,
  due: m.tasks_sort_due,
  priority: m.tasks_sort_priority,
  created: m.tasks_sort_created,
  title: m.tasks_sort_title,
}

/**
 * Tasks of a term, a course or the whole Program (M05 §5.1, §5.2): the tasks of one list, with
 * a new task added from the button by the title or the empty row at the end. The lists are in a column on the left, or, where the page has no room for it, in a
 * menu on the title. Titles are edited in place; "Edit details" in a row's ⋯ menu
 * (or Enter on the selected row) opens the details dialog. The course page is the same list fixed to
 * the course, with the smart lists as a segmented control.
 */
export default function TasksPage({ scope }: PageProps) {
  const programId = scope.programId
  const termId = scope.kind === 'term' ? scope.termId : undefined
  const courseId = scope.kind === 'course' ? scope.courseId : undefined
  const taskScope = { programId, termId, courseId }
  const scopeId = taskScopeId(taskScope)
  const [stored, setSelection, selectionLoaded] = useTaskSelection(scopeId)
  const lists = useTaskLists(programId)
  const selection = knownSelection(stored, lists.data?.items)
  const key = selectionKey(selection)
  const [viewPref, setViewPref, viewLoaded] = useUiPref(TASK_VIEW_PREF, DEFAULT_VIEW_PREF, {
    scope: taskViewPrefScope(scopeId, selection),
    displayOnly: true,
  })
  const { settings, loaded: settingsLoaded } = useTaskSettingsState(programId)
  // The task queries' keys come from the remembered list and sort: wait for them, or a cold
  // start would fetch the default list first and then the remembered one.
  const ready = selectionLoaded && viewLoaded
  // Only the finished section depends on the settings (whether it is shown folded or open).
  const doneReady = ready && settingsLoaded
  const navigate = useNavigate()
  // A task saved into another term leaves this term's page; a toast says where it went (M05 §10).
  const { actions, pending } = useTaskActions(
    termId
      ? {
          termId,
          listId: selection.kind === 'list' ? selection.listId : undefined,
          open: (id) => void navigate({ to: termPath(programId, id, 'tasks') }),
        }
      : undefined,
  )
  useTaskLinkQueries(programId)
  const counts = useTaskCounts(taskScope)
  const courses = useCourses(programId, termId).data?.items ?? []
  const completedView = selection.kind === 'smart' && selection.view === 'completed'
  const doneOpen = viewPref.doneOpen ?? settings.show_completed_in_lists
  // How many rows are loaded; a new selection starts over (see `select`).
  const [openLimit, setOpenLimit] = useState(TASKS_PAGE)
  const [doneLimit, setDoneLimit] = useState(DONE_PAGE)
  const tasks = useTasks(
    taskScope,
    selection,
    openListQuery(selection, viewPref.sort, { open: openLimit, done: doneLimit }),
    ready,
  )
  // Folded, the finished tasks are only counted: one row is fetched for the total.
  const finished = useTasks(
    taskScope,
    selection,
    { sort: 'created', completed: 'only', limit: doneOpen ? doneLimit : 1 },
    doneReady && !completedView,
  )
  const timezone = useTaskTimezone(programId)
  const today = useProgramToday(programId)
  const listRef = useRef<HTMLElement>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  // The task whose details dialog is open; it stays after closing until the dialog has faded out.
  const details = useDialogTarget<string>()
  const detailId = details.open ? details.target : null
  const setDetailId = (id: string | null) => (id ? details.show(id) : details.close())
  // The one row open for editing in place.
  const [editing, setEditing] = useState<{ id: string; focus: EditFocus } | null>(null)
  // Set while the new row at the end of the list is open; a new value starts a fresh task.
  const [newKey, setNewKey] = useState<number | null>(null)
  // Never reused: opening again while open (the click outside closes it first) remounts the row.
  const newCount = useRef(0)
  const draftKey = `${scopeId}:${selectionKey(selection)}`
  const unsaved = useUnsavedTask(draftKey)
  const adding = newKey !== null || unsaved !== null
  const deleting = useDialogTarget<Task>()
  const [draggingId, setDraggingId] = useState<string | null>(null)
  // Set by the arrow keys only, so a list that changes under the selection does not scroll.
  const [scrollTo, setScrollTo] = useState<ScrollRequest | null>(null)
  const [clearing, setClearing] = useState(false)
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  const open = completedView ? [] : (tasks.data?.items ?? [])
  const donePage = completedView ? tasks.data : finished.data
  const done = completedView || doneOpen ? (donePage?.items ?? []) : []
  const doneTotal = donePage?.total ?? 0
  const items = [...open, ...done]
  const selected = items.find((t) => t.id === selectedId) ?? null
  // A task a link opened (`?task=`, from the command palette): its details show even when the
  // list on screen does not hold it.
  const linkedId = useLinkedTask()
  const [linkSeen, setLinkSeen] = useState<string | null>(null)
  const [linkedSeen, setLinkedSeen] = useState<string | null>(null)
  if (linkedId !== linkSeen) {
    setLinkSeen(linkedId)
    if (linkedId) {
      setLinkedSeen(linkedId)
      setSelectedId(linkedId)
      setDetailId(linkedId)
      setScrollTo({ id: linkedId })
      setEditing(null)
      setNewKey(null)
    }
  }
  // A new task asked for from elsewhere (the desktop app's menu): its row opens here, in the
  // Inbox when the list on screen is of what is done.
  const linkedNew = useLinkedNewTask()
  const [newSeen, setNewSeen] = useState<number | null>(null)
  if (linkedNew !== newSeen) {
    setNewSeen(linkedNew)
    if (linkedNew) {
      setEditing(null)
      setNewKey(linkedNew)
    }
  }
  useEffect(() => {
    if (linkedNew && completedView) setSelection({ kind: 'inbox' })
  }, [linkedNew, completedView, setSelection])
  const linked = useQuery({
    ...tasksItemGetOptions({ path: { task_id: linkedSeen ?? '' } }),
    enabled: linkedSeen !== null && detailId === linkedSeen,
  })
  const found = details.target
    ? (items.find((t) => t.id === details.target) ??
      (linked.data && linked.data.id === details.target ? linked.data : null))
    : null
  // The last copy of it, so the dialog keeps its content while it fades out after a delete.
  const [shownDetail, setShownDetail] = useState<Task | null>(null)
  if (found && found !== shownDetail) setShownDetail(found)
  // Forgotten once the dialog has closed, so opening the same task again starts afresh.
  else if (!details.target && shownDetail) setShownDetail(null)
  const detail = found ?? (shownDetail?.id === details.target ? shownDetail : null)
  // Gone while open (deleted or moved away elsewhere): the dialog closes.
  if (details.open && !found && shownDetail?.id === details.target) details.close()
  const sortableRows =
    viewPref.sort === 'manual' && (selection.kind === 'list' || selection.kind === 'inbox')
  const listChoices =
    lists.data?.items.filter((l) => !termId || !l.term_id || l.term_id === termId) ?? []

  const select = (next: Selection) => {
    setSelection(next)
    setOpenLimit(TASKS_PAGE)
    setDoneLimit(DONE_PAGE)
    setSelectedId(null)
    setDetailId(null)
    setEditing(null)
    setNewKey(null)
  }
  const stopEditing = (id: string) => setEditing((current) => (current?.id === id ? null : current))
  // The callbacks are shared by every row, so only the rows whose task, selection or editing
  // changed render again. A row opening closes the new row (which adds what was typed) and back.
  const startEditing = (id: string, focus: EditFocus) => {
    setNewKey(null)
    setEditing({ id, focus })
  }
  const openNew = () => {
    setEditing(null)
    newCount.current += 1
    setNewKey(newCount.current)
  }
  const editDetails = (id: string) => {
    // The details dialog takes over: the open row closes (saving what was typed) first.
    stopEditing(id)
    setSelectedId(id)
    setDetailId(id)
  }
  const hideCourse = Boolean(courseId)
  const rowProps = (task: Task) => ({
    task,
    courses,
    today,
    selected: task.id === selectedId,
    onSelect: setSelectedId,
    editing: editing?.id === task.id ? editing.focus : null,
    onStartEdit: startEditing,
    onStopEdit: stopEditing,
    onEdit: editDetails,
    onDelete: deleting.show,
    actions,
    hideCourse,
  })
  const step = (delta: number) => {
    const index = open.findIndex((t) => t.id === selectedId)
    const next = open[Math.min(open.length - 1, Math.max(0, index + delta))]
    if (!next) return
    setSelectedId(next.id)
    setScrollTo({ id: next.id })
  }
  // Keys act on the list only when focus is on the page or in the list, not in a dialog or sheet.
  // They are skipped (`ignoreEventWhen`) rather than returned from, so a skipped key keeps its
  // default action, e.g. arrows still scroll and Enter still presses the focused button.
  const outsideList = (event: KeyboardEvent) => {
    const target = event.target
    if (!(target instanceof Element)) return false
    return target !== document.body && !listRef.current?.contains(target)
  }
  // Space and Enter belong to a focused control; they act on the selected task only when nothing
  // in particular has focus.
  const onControl = (event: KeyboardEvent) => event.target !== document.body
  useHotkey('n', openNew, { enabled: !completedView, ignoreEventWhen: outsideList })
  useHotkey('down, up', (event) => step(event.key === 'ArrowUp' ? -1 : 1), {
    enabled: open.length > 0,
    ignoreEventWhen: (event) =>
      outsideList(event) || (selectedId === null && event.target === document.body),
  })
  useHotkey(
    'space',
    () => {
      // Space again while a checked-off task waits in place unchecks it.
      if (selected)
        void actions.complete(
          selected.id,
          selected.completed_at === null && !isCompleting(selected.id),
        )
    },
    { enabled: selected !== null, ignoreEventWhen: onControl },
  )
  useHotkey(
    'enter',
    () => {
      if (selected) setDetailId(selected.id)
    },
    { enabled: selected !== null, ignoreEventWhen: onControl },
  )
  useHotkey(
    'delete, backspace',
    () => {
      if (selected) deleting.show(selected)
    },
    // An assessment's task goes only with its assessment.
    { enabled: selected?.assessment_id === null, ignoreEventWhen: outsideList },
  )

  const place = {
    ...newTaskPlace(selection, { termId, courseId, today, priority: settings.default_priority }),
    page: { scope: scope.kind, id: scopeId },
  }
  // Pasted text read for its dates waits at the end of the list, where it was pasted.
  const pasted = usePastedImports({ programId, scope: { termId, courseId } })
  const showPasted = pasted.any
  const newRow = completedView ? null : (
    <NewTaskRow
      draftKey={draftKey}
      programId={programId}
      openKey={newKey}
      onOpen={openNew}
      onClose={() => setNewKey(null)}
      place={place}
      courses={courses}
      today={today}
      timezone={timezone}
      hideCourse={hideCourse}
      smartParsing={settings.smart_parsing}
      onAdd={(body) => actions.create(programId, body)}
    />
  )

  const onDragStart = ({ active }: DragStartEvent) => setDraggingId(String(active.id))
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    setDraggingId(null)
    if (!over || active.id === over.id) return
    const ids = open.map((t) => t.id)
    const next = arrayMove(ids, ids.indexOf(String(active.id)), ids.indexOf(String(over.id)))
    const after = next[next.indexOf(String(active.id)) + 1]
    void actions.move(String(active.id), { before_task_id: after ?? null })
  }

  const title =
    selection.kind === 'smart'
      ? SMART_VIEWS.find((v) => v.view === selection.view)?.title()
      : selection.kind === 'inbox'
        ? INBOX.title()
        : selection.kind === 'list'
          ? listChoices.find((l) => l.id === selection.listId)?.name
          : courses.find((c) => c.id === selection.courseId)?.title

  const emptyText =
    selection.kind === 'smart' && selection.view === 'today'
      ? { title: m.tasks_today_empty(), description: m.tasks_empty_description() }
      : selection.kind === 'smart' && selection.view === 'flagged'
        ? { title: m.tasks_empty_flagged(), description: m.tasks_empty_description() }
        : selection.kind === 'smart' && selection.view === 'scheduled'
          ? { title: m.tasks_empty_scheduled(), description: m.tasks_empty_scheduled_description() }
          : { title: m.tasks_empty_title(), description: m.tasks_empty_description() }
  // Only where the finished tasks listed are exactly what would go: not in smart lists that
  // filter by date or flag, and not in Unsorted.
  const canClear = completedView || selection.kind === 'list' || selection.kind === 'course'

  const clearScope = {
    list_id: selection.kind === 'list' ? selection.listId : undefined,
    term_id: termId,
    course_id: courseId ?? (selection.kind === 'course' ? selection.courseId : undefined),
  }

  return (
    <div
      className="flex gap-6"
      // A task's details open from its row, a list's dialog from the lists: they load as the
      // pointer or focus comes to the page.
      onPointerEnter={preloadTasksDialogs}
      onFocus={preloadTasksDialogs}
    >
      {/* The lists get a column of their own where the page is wide enough, a menu by the title
          where it is not (not on a course's page). By the content's width in CSS, so the page
          is drawn at once in its final layout. */}
      {courseId ? null : (
        <TaskListsColumn
          className="sticky top-0 hidden self-start @page-lg/main:flex"
          programId={programId}
          termId={termId}
          selection={selection}
          onSelect={select}
          counts={counts.data}
          lists={lists.data?.items ?? []}
          courses={courses}
          actions={actions}
        />
      )}
      {/* Rows pad their text by 8px for their hover, so the column reaches 8px past the content
          edge on both sides and the toolbar pads by the same: text lines up with other pages. */}
      <section
        ref={listRef}
        className="-mx-2 flex min-w-0 flex-1 flex-col gap-3"
        aria-label={title}
      >
        <div className={cn(PAGE_TOOLBAR, 'justify-between px-2')}>
          {courseId ? (
            <ToggleGroup
              size="sm"
              className={SEGMENTED}
              value={[key]}
              onValueChange={(value) => value[0] && select(parseSelection(value[0]))}
            >
              {SMART_VIEWS.map((v) => (
                <ToggleGroupItem key={v.view} value={v.view} className={SEGMENT}>
                  {v.title()}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          ) : (
            <>
              <h2 className={cn(PAGE_HEADING, 'hidden truncate @page-lg/main:block')}>{title}</h2>
              <div className="min-w-0 @page-lg/main:hidden">
                <TasksViewMenu
                  programId={programId}
                  termId={termId}
                  title={title}
                  selection={selection}
                  onSelect={select}
                  counts={counts.data}
                  lists={lists.data?.items ?? []}
                  courses={courses}
                  actions={actions}
                />
              </div>
            </>
          )}
          <div className="flex items-center gap-1">
            <DropdownMenu>
              <DropdownMenuTrigger
                render={<Button variant="ghost" size="sm" disabled={completedView} />}
              >
                <ArrowDownUp aria-hidden />
                {SORT_NAMES[viewPref.sort]()}
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuRadioGroup
                  value={viewPref.sort}
                  onValueChange={(value) => setViewPref({ ...viewPref, sort: value as SortKey })}
                >
                  {SORT_KEYS.map((sort) => (
                    <DropdownMenuRadioItem key={sort} value={sort}>
                      {SORT_NAMES[sort]()}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            {completedView ? null : (
              <Button size="sm" onClick={openNew}>
                <Plus aria-hidden />
                {m.tasks_new_row()}
              </Button>
            )}
          </div>
        </div>
        <AsyncBoundary query={tasks}>
          {() => (
            <>
              {!completedView && open.length === 0 && !adding && !showPasted ? (
                // With finished tasks: collapsed, after their row (which stays put) and centred in
                // the rest; opened, just above their list instead of far below it.
                <Empty
                  className={
                    doneTotal === 0 ? undefined : doneOpen ? 'flex-none py-8' : 'order-last'
                  }
                >
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <ListChecks aria-hidden />
                    </EmptyMedia>
                    <EmptyTitle>{emptyText.title}</EmptyTitle>
                    <EmptyDescription>{emptyText.description}</EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : null}
              {/* One block, so the section's spacing does not open a gap above the new row. An
                  empty list shows the new row only while it is open. */}
              {open.length > 0 || (newRow && adding) || showPasted ? (
                <div>
                  {open.length === 0 ? null : sortableRows ? (
                    <DndContext
                      sensors={sensors}
                      collisionDetection={closestCenter}
                      onDragStart={onDragStart}
                      onDragEnd={onDragEnd}
                      onDragCancel={() => setDraggingId(null)}
                    >
                      <SortableContext
                        items={open.map((t) => t.id)}
                        strategy={verticalListSortingStrategy}
                      >
                        <VirtualTaskList
                          tasks={open}
                          keepId={draggingId ?? editing?.id}
                          scrollTo={scrollTo}
                          renderRow={(task, row) => (
                            <SortableTaskRow key={task.id} {...rowProps(task)} virtual={row} />
                          )}
                        />
                      </SortableContext>
                    </DndContext>
                  ) : completedView ? null : (
                    <VirtualTaskList
                      tasks={open}
                      keepId={editing?.id}
                      scrollTo={scrollTo}
                      renderRow={(task, row) => (
                        <TaskRow key={task.id} {...rowProps(task)} virtual={row} />
                      )}
                    />
                  )}
                  {newRow || showPasted ? (
                    <ul>
                      {showPasted ? (
                        <PastedImports
                          state={pasted}
                          programId={programId}
                          courses={courses}
                          hideCourse={hideCourse}
                        />
                      ) : null}
                      {newRow}
                    </ul>
                  ) : null}
                  {!completedView && tasks.data?.next_cursor ? (
                    <ShowMore onClick={() => setOpenLimit(openLimit + TASKS_PAGE)} />
                  ) : null}
                </div>
              ) : null}
              {completedView ? (
                <CompletedRows
                  rows={done}
                  rowProps={rowProps}
                  editingId={editing?.id}
                  more={Boolean(donePage?.next_cursor)}
                  onMore={() => setDoneLimit(doneLimit + DONE_PAGE)}
                  onClear={() => setClearing(true)}
                />
              ) : doneTotal === 0 ? null : (
                <Collapsible
                  open={doneOpen}
                  onOpenChange={(next) => setViewPref({ ...viewPref, doneOpen: next })}
                >
                  <div className="flex items-center justify-between px-2">
                    <CollapsibleTrigger
                      render={
                        <Button variant="ghost" size="sm" className="gap-1 text-muted-foreground" />
                      }
                    >
                      <ChevronRight
                        aria-hidden
                        className={cn('transition-transform', doneOpen && 'rotate-90')}
                      />
                      {m.tasks_completed_count({ count: doneTotal })}
                    </CollapsibleTrigger>
                    {canClear ? (
                      <Button variant="destructive" size="sm" onClick={() => setClearing(true)}>
                        {m.tasks_clear_completed()}
                      </Button>
                    ) : null}
                  </div>
                  <CollapsibleContent>
                    <VirtualTaskList
                      tasks={done}
                      keepId={editing?.id}
                      renderRow={(task, row) => (
                        <TaskRow key={task.id} {...rowProps(task)} virtual={row} />
                      )}
                    />
                    {donePage?.next_cursor ? (
                      <ShowMore onClick={() => setDoneLimit(doneLimit + DONE_PAGE)} />
                    ) : null}
                  </CollapsibleContent>
                </Collapsible>
              )}
            </>
          )}
        </AsyncBoundary>
      </section>
      {detail ? (
        <OnDemand open={details.open} onFailed={details.close}>
          <TaskDetail
            key={detail.id}
            task={detail}
            lists={listChoices}
            courses={courses}
            actions={actions}
            open={details.open}
            onOpenChange={(next) => !next && details.close()}
            onOpenChangeComplete={details.props.onOpenChangeComplete}
          />
        </OnDemand>
      ) : null}
      <ConfirmDialog
        {...deleting.props}
        title={m.tasks_delete_title()}
        description={m.tasks_delete_description({
          title: deleting.target?.title ?? '',
        })}
        confirmLabel={m.common_delete()}
        onConfirm={() => {
          const id = deleting.target?.id
          deleting.close()
          if (id) {
            if (id === selectedId) setSelectedId(null)
            if (id === detailId) setDetailId(null)
            stopEditing(id)
            void actions.remove(id)
          }
        }}
      />
      <ConfirmDialog
        open={clearing}
        onOpenChange={setClearing}
        title={m.tasks_clear_title()}
        description={m.tasks_clear_description({ count: doneTotal })}
        confirmLabel={m.tasks_clear_completed()}
        pending={pending}
        onConfirm={() => {
          void actions.clearCompleted(programId, clearScope).then((cleared) => {
            if (cleared) setClearing(false)
          })
        }}
      />
    </div>
  )
}

/** Loads the next page of a list that has more tasks than are shown. */
function ShowMore({ onClick }: { onClick: () => void }) {
  return (
    <div className="px-2 pt-1">
      <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={onClick}>
        {m.tasks_show_more()}
      </Button>
    </div>
  )
}

function CompletedRows({
  rows,
  rowProps,
  editingId,
  more,
  onMore,
  onClear,
}: {
  rows: readonly Task[]
  rowProps: (task: Task) => React.ComponentProps<typeof TaskRow>
  editingId: string | undefined
  /** More finished tasks than are loaded. */
  more: boolean
  onMore: () => void
  onClear: () => void
}) {
  if (rows.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <CircleCheck aria-hidden />
          </EmptyMedia>
          <EmptyTitle>{m.tasks_completed_empty()}</EmptyTitle>
        </EmptyHeader>
      </Empty>
    )
  }
  return (
    <>
      <VirtualTaskList
        tasks={rows}
        keepId={editingId}
        renderRow={(task, row) => <TaskRow key={task.id} {...rowProps(task)} virtual={row} />}
      />
      {more ? <ShowMore onClick={onMore} /> : null}
      <div className="px-2">
        <Button variant="destructive" size="sm" onClick={onClear}>
          {m.tasks_clear_completed()}
        </Button>
      </div>
    </>
  )
}
