import type { Assessment, AssessmentCategory, CourseResult } from '@semestra/api-client'
import { gradingCourseResultUpdateMutation } from '@semestra/api-client/react-query'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Calculator, Flag, MoreHorizontal, X } from 'lucide-react'
import { useDialogTarget } from '@/lib/dialog-target'
import { toast } from 'sonner'
import { toastError } from '@/lib/errors'
import { PAGE_SEARCH, PAGE_TOOLBAR } from '@/lib/page'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/ui/dropdown-menu'
import { SEGMENT, SEGMENTED } from '@/lib/segmented'
import { SearchInput } from '@/components/SearchInput'
import { SelectionToolbar } from '@/components/SelectionToolbar'
import { ToggleGroup, ToggleGroupItem } from '@/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/tooltip'
import { type AssessmentFilter, FILTERS, filterLabel } from '../filter'
import { invalidateGrading, putInGradebook } from '../queries'
import { AddMenu } from './AddMenu'
import { PlanBar } from './PlanBar'
import { OfficialGradeDialog } from '../on-demand'
import { BatchActions } from './BatchActions'
import { OnDemand } from '@/components/OnDemand'

/**
 * The header bar of the gradebook table; in plan mode it is the `PlanBar`, and while assessments
 * are checked the batch actions take the filters' place (`SelectionToolbar`).
 */
export function GradebookToolbar({
  programId,
  result,
  filter,
  onFilterChange,
  search,
  onSearchChange,
  planning,
  canPlan,
  finished,
  hasAssumptions,
  onPlanningChange,
  onClearAssumptions,
  grouped,
  onGroupedChange,
  onAdd,
  categories,
  assessments,
  onBatchWeight,
  onBatchDelete,
}: {
  programId: string
  result: CourseResult
  filter: AssessmentFilter
  onFilterChange: (filter: AssessmentFilter) => void
  search: string
  onSearchChange: (search: string) => void
  planning: boolean
  /** Plan mode needs weights that add up to 100%. */
  canPlan: boolean
  /** The course is settled or over: nothing is left to plan, so the button is not offered. */
  finished: boolean
  hasAssumptions: boolean
  onPlanningChange: (planning: boolean) => void
  onClearAssumptions: () => void
  grouped: boolean
  onGroupedChange: (grouped: boolean) => void
  onAdd: () => void
  categories: readonly AssessmentCategory[]
  assessments: readonly Assessment[]
  onBatchWeight: (selected: readonly Assessment[]) => void
  onBatchDelete: (selected: readonly Assessment[]) => void
}) {
  if (planning) {
    return (
      <PlanBar
        hint={m.grading_plan_hint()}
        hasAssumptions={hasAssumptions}
        onClearAssumptions={onClearAssumptions}
        onExit={() => onPlanningChange(false)}
      />
    )
  }
  const plan = (
    <Button
      variant="secondary"
      size="sm"
      disabled={!canPlan}
      onClick={() => onPlanningChange(true)}
    >
      <Calculator aria-hidden />
      {m.grading_plan()}
    </Button>
  )
  return (
    <div className={PAGE_TOOLBAR}>
      <SelectionToolbar
        className="mr-auto"
        countLabel={(count) => m.common_selected_count({ count })}
        label={m.grading_batch_actions()}
        actions={
          <BatchActions
            courseId={result.course_id}
            assessments={assessments}
            categories={categories}
            onWeight={onBatchWeight}
            onDelete={onBatchDelete}
          />
        }
      >
        <ToggleGroup
          aria-label={m.grading_filter()}
          size="sm"
          className={SEGMENTED}
          value={[filter]}
          onValueChange={([next]) => next && onFilterChange(next as AssessmentFilter)}
        >
          {FILTERS.map((f) => (
            <ToggleGroupItem key={f} value={f} className={SEGMENT}>
              {filterLabel(f)}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <SearchInput
          className={PAGE_SEARCH}
          label={m.grading_search_assessments()}
          value={search}
          onValueChange={onSearchChange}
        />
      </SelectionToolbar>
      {finished ? null : canPlan ? (
        plan
      ) : (
        <Tooltip>
          {/* A disabled button gets no pointer events; the wrapper shows why it is off. */}
          <TooltipTrigger render={<span className="inline-flex" />}>{plan}</TooltipTrigger>
          <TooltipContent>{m.grading_plan_needs_weights()}</TooltipContent>
        </Tooltip>
      )}
      <AddMenu programId={programId} courseId={result.course_id} onAdd={onAdd} />
      <MoreMenu result={result} grouped={grouped} onGroupedChange={onGroupedChange} />
    </div>
  )
}

/** The table's view option and less frequent course actions: the official grade. */
function MoreMenu({
  result,
  grouped,
  onGroupedChange,
}: {
  result: CourseResult
  grouped: boolean
  onGroupedChange: (grouped: boolean) => void
}) {
  const queryClient = useQueryClient()
  const official = useDialogTarget<true>()
  const update = useMutation({
    ...gradingCourseResultUpdateMutation(),
    onError: toastError,
    onSuccess: (saved) => {
      putInGradebook(queryClient, saved.course_id, { result: saved })
      invalidateGrading(queryClient)
    },
  })
  // A pass/fail course's official result is the pass or fail itself.
  const passFail = result.basis === 'pass_fail'
  const hasOfficial = passFail
    ? result.pass_fail_result !== null
    : result.final_override_percentage !== null
  const setOfficialValue = (body: {
    final_override_percentage?: number | null
    pass_fail_result?: 'pass' | 'fail' | null
  }) => update.mutateAsync({ path: { course_id: result.course_id }, body })
  const removeOfficial = () => {
    const before = passFail
      ? { pass_fail_result: result.pass_fail_result }
      : { final_override_percentage: result.final_override_percentage }
    void setOfficialValue(
      passFail ? { pass_fail_result: null } : { final_override_percentage: null },
    ).then(
      () =>
        toast(passFail ? m.grading_official_result_removed() : m.grading_official_removed(), {
          action: { label: m.common_undo(), onClick: () => void setOfficialValue(before) },
        }),
      () => undefined,
    )
  }
  return (
    <>
      <DropdownMenu>
        <Tooltip>
          <TooltipTrigger
            render={
              <DropdownMenuTrigger
                render={
                  <Button variant="ghost" size="icon-sm" aria-label={m.common_more_actions()} />
                }
              />
            }
          >
            <MoreHorizontal aria-hidden />
          </TooltipTrigger>
          <TooltipContent>{m.common_more_actions()}</TooltipContent>
        </Tooltip>
        <DropdownMenuContent align="end" className="w-52">
          <DropdownMenuGroup>
            <DropdownMenuCheckboxItem checked={grouped} onCheckedChange={onGroupedChange}>
              {m.grading_group_by_category()}
            </DropdownMenuCheckboxItem>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => official.show(true)}>
            <Flag aria-hidden />
            {passFail
              ? hasOfficial
                ? m.grading_official_result_edit()
                : m.grading_official_result_set()
              : hasOfficial
                ? m.grading_official_edit()
                : m.grading_official_set()}
          </DropdownMenuItem>
          {hasOfficial ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onClick={removeOfficial}>
                <X aria-hidden />
                {passFail ? m.grading_official_result_remove() : m.grading_official_remove()}
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {official.target ? (
        <OnDemand open={official.open} onFailed={official.close}>
          <OfficialGradeDialog result={result} {...official.props} />
        </OnDemand>
      ) : null}
    </>
  )
}
