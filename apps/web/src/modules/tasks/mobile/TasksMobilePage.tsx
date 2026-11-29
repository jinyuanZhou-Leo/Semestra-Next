import { ListChecks, Plus } from 'lucide-react'
import { useState } from 'react'
import type { PageProps } from '@/app/extensions'
import { MobilePage } from '@/app/mobile/MobilePage'
import { useUiPref } from '@/app/ui-pref'
import { m } from '@/paraglide/messages'
import { useCourses } from '@/modules/academics/queries'
import { Button } from '@/ui/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/ui/empty'
import { NativeSelect, NativeSelectOptGroup, NativeSelectOption } from '@/ui/native-select'
import { Skeleton } from '@/ui/skeleton'
import { useTaskActions } from '../actions'
import { newTaskPlace } from '../new-task'
import { coursesForList } from '../term-rule'
import {
  useProgramTimezone,
  useProgramToday,
  useTaskLists,
  useTaskSettings,
  useTasks,
} from '../queries'
import { INBOX, SMART_VIEWS, parseSelection, selectionKey } from '../types'
import { NewTaskSheet } from './NewTaskSheet'
import { TaskSections, groupByDue } from './TaskSections'

// The finished tasks stay on the desktop; a phone lists what is still to do.
const VIEWS = SMART_VIEWS.filter((view) => view.view !== 'completed')

/**
 * The Tasks page on a phone (M17): a smart list, Unsorted or one list, grouped by when the tasks
 * are due. The button by the list picker adds a task in a drawer. Sorting, dragging and managing lists stay on the
 * desktop.
 */
export default function TasksMobilePage({ scope }: PageProps) {
  const { programId } = scope
  const [key, setKey, keyLoaded] = useUiPref('tasks.phone_selection', 'all')
  const lists = useTaskLists(programId).data?.items ?? []
  const parsed = parseSelection(key)
  // A list deleted elsewhere falls back to All.
  const selection =
    parsed.kind === 'list' && lists.length > 0 && !lists.some((l) => l.id === parsed.listId)
      ? parseSelection('all')
      : parsed.kind === 'course' || (parsed.kind === 'smart' && parsed.view === 'completed')
        ? parseSelection('all')
        : parsed
  // Not with the default list first: wait for the remembered one.
  const tasks = useTasks({ programId }, selection, { sort: 'due', completed: 'hide' }, keyLoaded)
  const timezone = useProgramTimezone(programId)
  const today = useProgramToday(programId)
  const { actions } = useTaskActions()
  const items = tasks.data?.items
  const settings = useTaskSettings(programId)
  const [adding, setAdding] = useState(false)
  const courses = useCourses(programId, undefined, { enabled: adding }).data?.items ?? []
  const title =
    selection.kind === 'smart'
      ? (VIEWS.find((view) => view.view === selection.view)?.title() ?? '')
      : selection.kind === 'inbox'
        ? INBOX.title()
        : (lists.find((list) => selection.kind === 'list' && list.id === selection.listId)?.name ??
          '')
  return (
    <MobilePage
      title={m.tasks_name()}
      subtitle={
        tasks.data ? `${title} · ${m.mobile_tasks_open({ count: tasks.data.total })}` : null
      }
      action={
        <div className="flex items-center gap-2">
          <NativeSelect
            size="sm"
            aria-label={m.mobile_tasks_view()}
            value={selectionKey(selection)}
            onChange={(event) => setKey(event.target.value)}
          >
            {VIEWS.map((view) => (
              <NativeSelectOption key={view.view} value={view.view}>
                {view.title()}
              </NativeSelectOption>
            ))}
            <NativeSelectOption value="inbox">{INBOX.title()}</NativeSelectOption>
            {lists.length > 0 ? (
              <NativeSelectOptGroup label={m.mobile_tasks_lists()}>
                {lists.map((list) => (
                  <NativeSelectOption key={list.id} value={`list:${list.id}`}>
                    {list.name}
                  </NativeSelectOption>
                ))}
              </NativeSelectOptGroup>
            ) : null}
          </NativeSelect>
          <Button size="icon-sm" aria-label={m.tasks_new_row()} onClick={() => setAdding(true)}>
            <Plus aria-hidden />
          </Button>
        </div>
      }
    >
      {!items ? (
        <div className="flex flex-col gap-2 px-4 pt-5">
          <Skeleton className="h-14 rounded-2xl" />
          <Skeleton className="h-14 rounded-2xl" />
        </div>
      ) : items.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <ListChecks aria-hidden />
            </EmptyMedia>
            <EmptyTitle>{m.tasks_empty_title()}</EmptyTitle>
            <EmptyDescription>{m.tasks_empty_description()}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <TaskSections programId={programId} groups={groupByDue(items, today)} />
      )}
      <NewTaskSheet
        // A new list starts the drawer from its own defaults.
        key={selectionKey(selection)}
        open={adding}
        onClose={() => setAdding(false)}
        place={newTaskPlace(selection, { today, priority: settings.default_priority })}
        // A term's list takes only that term's courses (M05 §3).
        courses={coursesForList(
          courses,
          lists.find((list) => selection.kind === 'list' && list.id === selection.listId),
        )}
        today={today}
        timezone={timezone}
        smartParsing={settings.smart_parsing}
        onAdd={(body) => actions.create(programId, body)}
      />
    </MobilePage>
  )
}
