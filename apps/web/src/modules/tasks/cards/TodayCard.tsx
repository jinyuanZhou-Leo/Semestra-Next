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
import { useUnsavedTask } from '../unsaved'
import { useTaskTimezone, useProgramToday, useTaskSettings, useTodayTasks } from '../queries'
import { OnDemand } from '@/components/OnDemand'

/** Tasks due today and overdue ones; the header's add button adds one due today (M05 §5.3). */
export default function TodayCard({ scope, instanceId }: CardProps) {
  const termId = scope.kind === 'term' ? scope.termId : undefined
  const tasks = useTodayTasks(scope.programId, termId).data?.items
  const { actions } = useTaskActions()
  const timezone = useTaskTimezone(scope.programId)
  const today = useProgramToday(scope.programId)
  const settings = useTaskSettings(scope.programId)
  const openKey = useNewTaskOpen(instanceId)
  const unsaved = useUnsavedTask(instanceId)
  const adding = openKey !== null || unsaved !== null
  // Text pasted in this card is read and reviewed in it.
  const pasted = usePastedImports({ programId: scope.programId, scope: {}, origin: instanceId })
  const courses = useCourses(scope.programId, termId, {
    enabled: adding || pasted.any,
  }).data?.items
  if (!tasks) return <CardSkeleton />
  return (
    <div className={CARD_LIST}>
      <CompactTasks
        programId={scope.programId}
        tasks={tasks}
        actions={actions}
        emptyTitle={m.tasks_today_empty()}
        newRow={
          !adding && !pasted.any ? null : (
            <>
              {pasted.any ? (
                <PastedImports
                  state={pasted}
                  programId={scope.programId}
                  courses={courses ?? []}
                  compact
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
                    place={newTaskPlace(
                      { kind: 'smart', view: 'today' },
                      { termId, today, priority: settings.default_priority },
                    )}
                    courses={courses ?? []}
                    today={today}
                    timezone={timezone}
                    smartParsing={settings.smart_parsing}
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
