import type { Course, ImportSessionDetail } from '@semestra/api-client'
import type { ImportItem } from '@/modules/imports/types'
import { useQueryClient } from '@tanstack/react-query'
import { ChevronDown } from 'lucide-react'
import { useState } from 'react'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { toastError } from '@/lib/errors'
import { cn } from '@/lib/utils'
import { courseColor, courseLabel } from '@/modules/academics/color'
import { NextToCheck } from '@/modules/imports/components/NextToCheck'
import { ItemCheckbox, ReviewRow } from '@/modules/imports/components/ReviewRow'
import { useWorthKeeping } from '@/modules/imports/components/worth-keeping'
import { courseRef } from '@/modules/imports/labels'
import { trackEdit, useItemUpdate, useSessionActions } from '@/modules/imports/queries'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/ui/dropdown-menu'
import { ScrollArea } from '@/ui/scroll-area'
import { markJustAdded } from '../../just-added'
import { invalidateTasks, taskQueryKeys } from '../../queries'
import { refreshed } from '@/app/api'
import { CourseMenuItems } from '../TaskChips'
import { Block, type BlockProps, Heading, OPEN_CIRCLE } from './PastedBlocks'

/**
 * What a pasted text found, to check and add: the new to-dos, and the events of an earlier import
 * it moves under their own heading. After adding, only what could not be written is left.
 */
export function Review({ session, anchor, compact, onClose, ...shared }: BlockProps) {
  const queryClient = useQueryClient()
  const actions = useSessionActions(session.id)
  const [confirming, setConfirming] = useState(false)
  const [expanded, setExpanded] = useState<string | null>(null)
  const keep = useWorthKeeping(session)
  const committed = session.status === 'committed'
  const failedIds = session.items.filter((i) => i.result?.error_code).map((i) => i.id)
  const toWrite = session.items.filter(
    (i) => i.decision === 'accept' && !(i.result && !i.result.error_code),
  )
  const add = (itemIds?: string[]) =>
    void actions.commit({
      itemIds,
      onCommitted: async (result) => {
        const written = result.session.items.filter((i) => i.result && !i.result.error_code)
        if (written.length < result.session.items.filter((i) => i.result).length) return
        // All in: the to-dos come into the list before the block closes up in their favour.
        await refreshed(queryClient, { predicate: (q) => taskQueryKeys.isItemQuery(q.queryKey) })
        invalidateTasks(queryClient)
        markJustAdded(written.map(taskOf).filter((id) => id !== null))
        onClose()
      },
    })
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
            ? failedIds.length === 1
              ? m.imports_result_failed_one()
              : m.imports_result_failed({ count: failedIds.length })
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
                status={session.status}
                item={item}
                checkbox={<DecideBox session={session} item={item} />}
                checking={expanded === item.id}
                onChecked={() => setExpanded(null)}
                aside={
                  shared.hideCourse || item.type !== 'task' ? null : (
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
              disabled={actions.discarding}
              onClick={() => (keep ? setConfirming(true) : void actions.discard())}
            >
              {m.imports_discard()}
            </Button>
            <ConfirmDialog
              open={confirming}
              onOpenChange={setConfirming}
              title={m.imports_discard_title()}
              description={m.imports_discard_description()}
              confirmLabel={m.imports_discard()}
              pending={actions.discarding}
              onConfirm={() => void actions.discard()}
            />
          </>
        )}
        {committed ? null : <NextToCheck items={session.items} onOpen={setExpanded} size="sm" />}
        {committed ? (
          <Button size="sm" disabled={actions.committing} onClick={() => add(failedIds)}>
            {failedIds.length === 1
              ? m.imports_retry_failed_one()
              : m.imports_retry_failed({ count: failedIds.length })}
          </Button>
        ) : (
          <Button
            size="sm"
            disabled={toWrite.length === 0 || actions.committing}
            onClick={() => add()}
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
  { key: 'tasks', label: m.imports_dest_tasks, types: ['task'] },
  { key: 'events', label: m.imports_section_events, types: ['event_patch'] },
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
      status={session.status}
      item={item}
      onCheckedChange={(accept) => update({ decision: accept ? 'accept' : 'reject' })}
    />
  )
}

function courseIdOf(ref: unknown): string | null {
  return typeof ref === 'string' && ref.startsWith('course:') ? ref.slice('course:'.length) : null
}

/** Where a to-do goes: its course, or none. */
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
  const courseId = courseIdOf(courseRef(item))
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
        <ScrollArea>
          <CourseMenuItems
            courseId={courseId}
            courses={courses}
            onPick={(id) => update({ data: { course_ref: id ? `course:${id}` : null } })}
          />
        </ScrollArea>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** The to-do an item added. */
function taskOf(item: ImportItem): string | null {
  return item.type === 'task' ? (item.result?.created_id ?? null) : null
}
