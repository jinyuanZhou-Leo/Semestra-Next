import type { Assessment, Gradebook } from '@semestra/api-client'
import { HideGrades } from '../components/GradeValue'
import { useQueryClient } from '@tanstack/react-query'
import { Suspense, useState } from 'react'
import { toast } from 'sonner'
import type { PageProps } from '@/app/extensions'
import { updateUiPref, useUiPref } from '@/app/ui-pref'
import { AsyncBoundary } from '@/components/AsyncBoundary'
import { useRowSelection } from '@/components/row-selection'
import { useDialogTarget } from '@/lib/dialog-target'
import { omitKey } from '@/lib/omit'
import { m } from '@/paraglide/messages'
import { AssessmentTable } from '../components/AssessmentTable'
import type { BatchTarget } from '../components/BatchDialogs'
import { GradebookToolbar } from '../components/GradebookToolbar'
import { useHighlightedAssessment } from '../components/use-highlight'
import { ForecastCard } from '../components/ForecastCard'
import { GradeComposition } from '../components/GradeComposition'
import { CourseTarget } from '../components/CourseTarget'
import { type AssessmentFilter, matchesSearch, progressOf } from '../filter'
import { useContributedColumns } from '../components/contributed'
import { useGradebook } from '../queries'
import { groupByCategory, isFolded } from '../sort'
import { usePlanSimulation } from '../use-plan'
import { DEFAULT_WHATIF, type WhatIf, activeScores } from '../whatif'
import { AssessmentDialog, BatchDialogs, preloadGradebookDialogs } from '../on-demand'

/** The course's grades: summary, plan mode and the assessment table (M03 §5.1). */
export default function CourseGradesPage({ scope }: PageProps) {
  const courseId = scope.kind === 'course' ? scope.courseId : ''
  return (
    <AsyncBoundary query={useGradebook(courseId)}>
      {(gradebook) => (
        <HideGrades hidden={gradebook.scale.hide_grades}>
          <CourseGrades key={courseId} gradebook={gradebook} programId={scope.programId} />
        </HideGrades>
      )}
    </AsyncBoundary>
  )
}

function CourseGrades({ gradebook, programId }: { gradebook: Gradebook; programId: string }) {
  const courseId = gradebook.course_id
  const [whatIf, setWhatIf] = useUiPref<WhatIf>('grading.whatif', DEFAULT_WHATIF, {
    scope: courseId,
  })
  const [grouped, setGrouped] = useUiPref('grading.group', false)
  const adding = useDialogTarget<true>()
  const [filter, setFilter] = useState<AssessmentFilter>('all')
  const [search, setSearch] = useState('')
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set())
  // Read once, so "due in 3 days" and the filters don't change between renders.
  const [now] = useState(Date.now)
  const { contributed, platformProgress } = useContributedColumns(
    programId,
    courseId,
    gradebook.assessments,
  )
  const highlighted = useHighlightedAssessment()
  const batch = useDialogTarget<BatchTarget>()
  const queryClient = useQueryClient()
  const { result, summary, finished } = gradebook
  const canPlan = summary.weights_ok && !finished
  const planning = whatIf.plan && canPlan
  const state = { scores: whatIf.scores, plan: planning }
  const planned = usePlanSimulation(gradebook, state)

  // Only rows on screen are checked: a filter or a collapsed group hides a row from the batch,
  // plan mode all of them.
  const visible = (a: Assessment) =>
    matchesSearch(a, search) &&
    (filter === 'all' || progressOf(a, platformProgress(a), now) === filter)
  const matching = gradebook.assessments.filter(visible)
  const shown = planning
    ? []
    : grouped
      ? groupByCategory(matching, gradebook.categories, (a) => a.category_id)
          .filter(
            (g) =>
              !isFolded(
                g.category,
                g.items.map((a) => a.id),
                collapsed,
                highlighted,
              ),
          )
          .flatMap((g) => g.items)
      : matching
  const selection = useRowSelection(shown.map((a) => a.id))

  const selected = shown.filter((a) => selection.has(a.id))

  const assumed = activeScores(gradebook.assessments, whatIf.scores)
  const assume = (assessmentId: string, percent: number | null) => {
    const rest = omitKey(whatIf.scores, assessmentId)
    setWhatIf({ ...whatIf, scores: percent === null ? rest : { ...rest, [assessmentId]: percent } })
  }
  const clearAssumptions = () => {
    const before = whatIf.scores
    setWhatIf({ ...whatIf, scores: {} })
    // Undo brings back only the scores, on top of whatever changed since (target, plan mode,
    // assumptions typed after clearing).
    const undo = () =>
      void updateUiPref<WhatIf>(queryClient, `grading.whatif.${courseId}`, (current) => ({
        ...DEFAULT_WHATIF,
        ...current,
        scores: { ...before, ...current?.scores },
      }))
    toast(m.grading_plan_cleared(), { action: { label: m.common_undo(), onClick: undo } })
  }

  return (
    <div
      className="space-y-4"
      // Its dialogs open from the toolbar and the rows: they load as the pointer or focus comes here.
      onPointerEnter={preloadGradebookDialogs}
      onFocus={preloadGradebookDialogs}
    >
      <div className="grid items-start gap-6 @page-gradebook/main:grid-cols-[minmax(0,1fr)_20rem]">
        <AssessmentTable
          programId={programId}
          courseId={courseId}
          assessments={gradebook.assessments}
          categories={gradebook.categories}
          figures={gradebook.summary.categories}
          whatIf={state}
          predictions={(planning ? planned : null)?.predictions ?? gradebook.summary.predictions}
          onAssume={assume}
          grouped={grouped}
          collapsed={collapsed}
          onToggleGroup={(key) =>
            setCollapsed((prev) => {
              const next = new Set(prev)
              if (!next.delete(key)) next.add(key)
              return next
            })
          }
          highlighted={highlighted}
          visible={visible}
          contributed={contributed}
          onClearFilter={() => {
            setFilter('all')
            setSearch('')
          }}
          selection={selection}
          toolbar={
            <GradebookToolbar
              programId={programId}
              result={result}
              filter={filter}
              onFilterChange={setFilter}
              search={search}
              onSearchChange={setSearch}
              planning={planning}
              canPlan={canPlan}
              finished={finished}
              hasAssumptions={Object.keys(assumed).length > 0}
              onPlanningChange={(plan) => {
                selection.clear()
                setWhatIf({ ...whatIf, plan })
              }}
              onClearAssumptions={clearAssumptions}
              grouped={grouped}
              onGroupedChange={setGrouped}
              onAdd={() => adding.show(true)}
              categories={gradebook.categories}
              selected={selected}
              onBatchWeight={() => batch.show({ kind: 'weight', assessments: selected })}
              onBatchDelete={() => batch.show({ kind: 'delete', assessments: selected })}
              onClearSelection={selection.clear}
            />
          }
        />
        {/* Until the table has room for its titles beside it, the summary comes first. */}
        <aside className="-order-1 grid gap-4 @page-sm/main:grid-cols-2 @page-gradebook/main:sticky @page-gradebook/main:top-4 @page-gradebook/main:order-none @page-gradebook/main:grid-cols-1">
          <GradeComposition gradebook={gradebook} />
          {finished ? null : (
            <ForecastCard
              gradebook={gradebook}
              planning={planning}
              planned={planned}
              whatIf={state}
              footer={
                <CourseTarget
                  gradebook={gradebook}
                  planning={planning}
                  planned={planned}
                  whatIf={state}
                  onChange={setWhatIf}
                />
              }
            />
          )}
        </aside>
      </div>
      {adding.target ? (
        <Suspense fallback={null}>
          <AssessmentDialog
            courseId={courseId}
            categories={gradebook.categories}
            {...adding.props}
          />
        </Suspense>
      ) : null}
      {batch.target ? (
        <Suspense fallback={null}>
          <BatchDialogs
            {...batch.props}
            courseId={courseId}
            target={batch.target}
            close={batch.close}
            onDeleted={selection.clear}
          />
        </Suspense>
      ) : null}
    </div>
  )
}
