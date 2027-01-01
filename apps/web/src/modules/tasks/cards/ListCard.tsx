import { CardSkeleton } from '@/app/board/CardSkeleton'
import { CARD_LIST } from '@/app/board/card-ui'
import type { CardProps } from '@/app/extensions'
import { useCourses } from '@/modules/academics/queries'
import { m } from '@/paraglide/messages'
import { useTaskActions } from '../actions'
import { CompactTasks } from '../components/CompactTasks'
import { PastedImports, usePastedImports } from '../components/pasted/PastedImports'
import { closeNewTask, newTaskPlace, useNewTaskOpen } from '../new-task'
import { NewTaskRow } from '../on-demand'
import { useTaskTimezone, useProgramToday, useTaskSettings, useTasks } from '../queries'
import { parseSelection } from '../types'
import type { ListCardSettings } from './schema'
import { useUnsavedTask } from '../unsaved'
import { OnDemand } from '@/components/OnDemand'

/** One list or smart list of the Program, term or course the card sits on (M05 §5.3). */
export default function ListCard({ scope, instanceId, settings }: CardProps<ListCardSettings>) {
  const termId = scope.kind === 'term' ? scope.termId : undefined
  const courseId = scope.kind === 'course' ? scope.courseId : undefined
  const taskScope = { programId: scope.programId, termId, courseId }
  const selection = parseSelection(settings.source)
  const tasks = useTasks(taskScope, selection, { sort: 'manual', completed: 'hide' })
  const { actions } = useTaskActions()
  const timezone = useTaskTimezone(scope.programId)
  const today = useProgramToday(scope.programId)
  const taskSettings = useTaskSettings(scope.programId)
  const openKey = useNewTaskOpen(instanceId)
  const unsaved = useUnsavedTask(instanceId)
  const adding = openKey !== null || unsaved !== null
  // Text pasted in this card is read and reviewed in it.
  const pasted = usePastedImports({ programId: scope.programId, scope: {}, origin: instanceId })
  const courses = useCourses(scope.programId, termId, {
    enabled: adding || pasted.any,
  }).data?.items
  if (!tasks.data) return <CardSkeleton />
  return (
    <div className={CARD_LIST}>
      <CompactTasks
        programId={scope.programId}
        tasks={tasks.data.items}
        actions={actions}
        emptyTitle={m.tasks_list_empty()}
        newRow={
          !adding && !pasted.any ? null : (
            <>
              {pasted.any ? (
                <PastedImports
                  state={pasted}
                  programId={scope.programId}
                  courses={courses ?? []}
                  compact
                  hideCourse={Boolean(courseId)}
                />
              ) : null}
              {!adding ? null : (
                <OnDemand open={true} onFailed={() => closeNewTask(instanceId)}>
                  <NewTaskRow
                    origin={instanceId}
                    draftKey={instanceId}
                    programId={scope.programId}
                    compact
                    openKey={openKey}
                    onClose={() => closeNewTask(instanceId)}
                    place={newTaskPlace(selection, {
                      termId,
                      courseId,
                      today,
                      priority: taskSettings.default_priority,
                    })}
                    courses={courses ?? []}
                    today={today}
                    timezone={timezone}
                    smartParsing={taskSettings.smart_parsing}
                    hideCourse={Boolean(courseId)}
                    onAdd={(body) => actions.create(scope.programId, body)}
                  />
                </OnDemand>
              )}
            </>
          )
        }
      />
    </div>
  )
}
