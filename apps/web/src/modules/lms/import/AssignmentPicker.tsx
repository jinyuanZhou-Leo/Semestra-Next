import type { AssignmentOut, ImportSessionDetail } from '@semestra/api-client'
import { lmsAssignmentListOptions, lmsCourseLinkGetOptions } from '@semestra/api-client/react-query'
import { useQuery } from '@tanstack/react-query'
import { ArrowRight, ClipboardList, Link2 } from 'lucide-react'
import { useSelector } from '@tanstack/react-store'
import { memo, useId, useState } from 'react'
import { useSettingsDialog } from '@/app/settings/use-settings-dialog'
import { AsyncBoundary } from '@/components/AsyncBoundary'
import { AiAction } from '@/components/AiAction'
import {
  RowSelectionContext,
  SelectCheckbox,
  useRowSelection,
  useSelection,
} from '@/components/row-selection'
import { errorMessage } from '@/lib/errors'
import { formatDateTime } from '@/lib/format'
import { FooterError } from '@/modules/imports/components/FooterError'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { DialogFooter } from '@/ui/dialog'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/ui/empty'
import { Field, FieldLabel } from '@/ui/field'
import { startAssignmentImport } from './assignments'
import { ProgramUnbound, startedSession } from './CoursePicker'
import { useProviderName } from '../providers'

/**
 * "Import assignments from LMS" (M09 §7.2): tick assignments and import them, the ones worth
 * points into the gradebook (with their to-dos), the others as to-dos; one already a to-do can be
 * added to the gradebook (`lms.assignment.add_to_gradebook`, in the same
 * review). Saved at once unless
 * something needs a decision; then the dialog shows the review.
 */
export function AssignmentPicker({
  courseId,
  onStarted,
}: {
  courseId: string
  onStarted: (session: ImportSessionDetail) => void
}) {
  const settings = useSettingsDialog()
  const state = useQuery(lmsCourseLinkGetOptions({ path: { course_id: courseId } }))
  return (
    <AsyncBoundary query={state}>
      {(data) =>
        data.link ? (
          <AssignmentList courseId={courseId} kind={data.link.provider} onStarted={onStarted} />
        ) : data.program_connection_id ? (
          <Empty className="min-h-0 flex-1">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Link2 aria-hidden />
              </EmptyMedia>
              <EmptyTitle>{m.lms_course_not_linked()}</EmptyTitle>
              <EmptyDescription>{m.lms_course_not_linked_hint()}</EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button size="sm" onClick={() => settings.open({ level: 'course', group: 'lms' })}>
                {m.lms_course_open_settings()}
              </Button>
            </EmptyContent>
          </Empty>
        ) : (
          <ProgramUnbound />
        )
      }
    </AsyncBoundary>
  )
}

function AssignmentList({
  courseId,
  kind: providerKind,
  onStarted,
}: {
  courseId: string
  kind: string
  onStarted: (session: ImportSessionDetail) => void
}) {
  const id = useId()
  const [starting, setStarting] = useState(false)
  const [startError, setStartError] = useState<string | null>(null)
  const assignments = useQuery(lmsAssignmentListOptions({ path: { course_id: courseId } }))
  const provider = useProviderName(providerKind) ?? providerKind
  // The ticks are a store the rows read (`row-selection`): ticking one renders that row, not
  // the list.
  const selection = useRowSelection(
    (assignments.data?.items ?? [])
      .filter((a) => a.import_action != null)
      .map((a) => a.external_id),
  )

  const start = () => {
    const picked = selection.ids.get()
    setStarting(true)
    setStartError(null)
    // Ones already to-dos go into the gradebook; the rest are imported.
    const asTasks = new Set(
      (assignments.data?.items ?? [])
        .filter((a) => a.import_action === 'add_to_gradebook')
        .map((a) => a.external_id),
    )
    startAssignmentImport(
      courseId,
      picked.filter((x) => !asTasks.has(x)),
      picked.filter((x) => asTasks.has(x)),
    )
      .then(startedSession)
      .then(onStarted, (error: unknown) => {
        setStartError(errorMessage(error))
        setStarting(false)
      })
  }

  return (
    <RowSelectionContext value={selection}>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <AsyncBoundary
          query={assignments}
          isEmpty={(data) => data.items.length === 0}
          empty={
            <Empty className="border-0 p-0">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <ClipboardList aria-hidden />
                </EmptyMedia>
                <EmptyTitle>{m.lms_assignments_empty({ provider })}</EmptyTitle>
              </EmptyHeader>
            </Empty>
          }
        >
          {(data) => (
            <ul>
              {data.items.map((a) => (
                <AssignmentOption
                  key={a.external_id}
                  assignment={a}
                  box={`${id}-${a.external_id}`}
                />
              ))}
            </ul>
          )}
        </AsyncBoundary>
      </div>
      <DialogFooter className="items-center">
        {startError ? <FooterError text={startError} /> : null}
        <StartButton state={starting ? 'running' : startError ? 'error' : 'idle'} onClick={start} />
      </DialogFooter>
    </RowSelectionContext>
  )
}

/** One assignment: its box, name and what it is (due, points); one imported has no box to tick. */
const AssignmentOption = memo(function AssignmentOption({
  assignment: a,
  box,
}: {
  assignment: AssignmentOut
  box: string
}) {
  // A to-do can still go into the gradebook (it keeps the to-do).
  const imported = a.import_action == null
  const detail = [
    a.group_name,
    a.due_at ? formatDateTime(a.due_at) : m.lms_no_due_date(),
    a.points != null ? m.lms_points({ points: a.points }) : null,
  ].filter(Boolean)
  return (
    <li>
      <Field
        orientation="horizontal"
        data-disabled={imported || undefined}
        className="rounded-xl px-2 py-1.5 hover:bg-muted/50"
      >
        <SelectCheckbox id={box} ids={imported ? [] : [a.external_id]} />
        <FieldLabel htmlFor={box} className="min-w-0 flex-1 font-normal">
          <span className="min-w-0 flex-1">
            <span className="block truncate">{a.name}</span>
            <span className="block truncate text-xs text-muted-foreground">
              {detail.join(' · ')}
            </span>
          </span>
          {a.import_action !== 'import' ? (
            <span className="shrink-0 text-xs text-muted-foreground">
              {imported ? m.lms_imported() : m.lms_in_tasks()}
            </span>
          ) : null}
        </FieldLabel>
      </Field>
    </li>
  )
})

/** "Import N": the one part of the picker that follows how many are ticked. */
function StartButton({
  state,
  onClick,
}: {
  state: 'running' | 'error' | 'idle'
  onClick: () => void
}) {
  const selection = useSelection()
  const count = useSelector(selection.ids, (ids) => ids.length)
  return (
    <AiAction
      state={state}
      label={m.lms_import_count({ count })}
      icon={ArrowRight}
      disabled={count === 0}
      className="w-60"
      onClick={onClick}
    />
  )
}
