import type { AssessmentCategory, Gradebook } from '@semestra/api-client'
import {
  gradingCategoryCreateMutation,
  gradingCategoryDeleteMutation,
  gradingCategoryReorderMutation,
  gradingCategoryUpdateMutation,
  gradingCourseResultUpdateMutation,
  gradingGradebookGetOptions,
  academicsCourseUpdateMutation,
} from '@semestra/api-client/react-query'
import { invalidateAcademics } from '@/modules/academics/queries'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { optimistic } from '@/app/optimistic'
import { type CellContext, createColumnHelper } from '@tanstack/react-table'
import { Plus, Trash2 } from 'lucide-react'
import { createContext, use, useId, useState } from 'react'
import type { SettingsSectionProps } from '@/app/extensions'
import {
  ChoiceControl,
  MoveMenuItems,
  NumberRow,
  RowMenu,
  SettingRow,
  SettingsBlock,
  SettingsGroup,
  SettingsNote,
  SettingsTable,
  settingsTableFeatures,
} from '@/app/settings'
import { AsyncBoundary } from '@/components/AsyncBoundary'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { useDialogTarget } from '@/lib/dialog-target'
import { toastError } from '@/lib/errors'
import { formatCredits } from '@/lib/format'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import { NewCategoryDialog } from './NewCategoryDialog'
import { Button } from '@/ui/button'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/ui/dropdown-menu'
import { Input } from '@/ui/input'
import { Switch } from '@/ui/switch'
import { ColorPickerButton } from '@/components/ColorPicker'
import { categoryColorValue, categoryName } from '../display'
import { gradebookChange, invalidateGrading, putInGradebook, useGradebook } from '../queries'
import { forecastOptions } from './forecast-options'

/** Course "Grades" settings (M03 §5.1): how it is graded, the forecast model, categories. */
export function CourseGradingSection({ scope }: SettingsSectionProps) {
  const courseId = scope?.kind === 'course' ? scope.courseId : ''
  return (
    <AsyncBoundary query={useGradebook(courseId)}>
      {(gradebook) => <CourseGrading gradebook={gradebook} />}
    </AsyncBoundary>
  )
}

function CourseGrading({ gradebook }: { gradebook: Gradebook }) {
  const queryClient = useQueryClient()
  const { result } = gradebook
  const basisId = useId()
  const forecastId = useId()
  const gpaId = useId()
  const passFail = result.basis === 'pass_fail'
  // Each switch and choice shows its new value as it is clicked, and goes back with a toast if
  // the server refuses it (M00 §4.7).
  const updateCourse = useMutation({
    ...optimistic(queryClient, academicsCourseUpdateMutation(), {
      scope: `course-grading:${gradebook.course_id}`,
      changes: ({ path, body }) => [
        gradebookChange(path.course_id, (book) => ({
          ...book,
          include_in_gpa: body.include_in_gpa ?? book.include_in_gpa,
        })),
      ],
      refresh: () => {
        invalidateAcademics(queryClient)
        invalidateGrading(queryClient)
      },
    }),
  })
  const update = useMutation({
    ...optimistic(queryClient, gradingCourseResultUpdateMutation(), {
      scope: `course-grading:${gradebook.course_id}`,
      changes: ({ path, body }) => [
        gradebookChange(path.course_id, (book) => ({
          ...book,
          result: {
            ...book.result,
            ...Object.fromEntries(Object.entries(body).filter(([, value]) => value !== undefined)),
          },
        })),
      ],
      refresh: () => invalidateGrading(queryClient),
    }),
  })
  const patch = (body: Parameters<typeof update.mutate>[0]['body']) =>
    update.mutate({ path: { course_id: gradebook.course_id }, body })
  const forecastItems = forecastOptions()
  const basisItems = [
    {
      value: 'percentage',
      label: m.grading_basis_percentage(),
      hint: m.grading_basis_percentage_hint(),
    },
    {
      value: 'pass_fail',
      label: m.grading_basis_pass_fail(),
      hint: m.grading_basis_pass_fail_hint(),
    },
  ] as const
  return (
    <div className="space-y-6">
      <SettingsGroup>
        <SettingRow
          searchId="basis"
          label={m.grading_basis()}
          labelId={basisId}
          description={m.grading_basis_hint()}
        >
          <ChoiceControl
            labelId={basisId}
            options={basisItems}
            value={result.basis}
            onChange={(basis) => {
              // Switching clears the other way's final grade or result; say so, with undo.
              const before =
                result.basis === 'pass_fail'
                  ? result.pass_fail_result === null
                    ? null
                    : { basis: result.basis, pass_fail_result: result.pass_fail_result }
                  : result.final_override_percentage === null
                    ? null
                    : {
                        basis: result.basis,
                        final_override_percentage: result.final_override_percentage,
                      }
              update.mutate(
                { path: { course_id: gradebook.course_id }, body: { basis } },
                {
                  // Only once it is done: a failed switch removed nothing.
                  onSuccess: () => {
                    if (!before) return
                    toast(
                      result.basis === 'pass_fail'
                        ? m.grading_official_result_removed()
                        : m.grading_official_removed(),
                      { action: { label: m.common_undo(), onClick: () => patch(before) } },
                    )
                  },
                },
              )
            }}
          />
        </SettingRow>
        {
          // An array, not a fragment, so the group still puts a hairline between the rows.
          [
            passFail ? (
              <NumberRow
                key="pass"
                searchId="pass-line"
                label={m.grading_pass_line()}
                description={m.grading_pass_line_hint({
                  value: formatCredits(gradebook.scale.pass_line),
                })}
                // Empty while the course follows the scale, which the placeholder shows.
                value={result.pass_threshold}
                placeholder={formatCredits(gradebook.scale.pass_line)}
                max={100}
                nullable
                onChange={(pass_threshold) => patch({ pass_threshold })}
              />
            ) : (
              <SettingRow
                key="gpa"
                searchId="in-gpa"
                label={m.grading_in_gpa()}
                labelId={gpaId}
                description={m.grading_in_gpa_hint()}
              >
                <Switch
                  aria-labelledby={gpaId}
                  checked={gradebook.include_in_gpa}
                  onCheckedChange={(include_in_gpa) =>
                    updateCourse.mutate({
                      path: { course_id: gradebook.course_id },
                      body: { include_in_gpa },
                    })
                  }
                />
              </SettingRow>
            ),
            <SettingRow
              key="forecast"
              searchId="forecast"
              label={m.grading_forecast_model()}
              labelId={forecastId}
              description={m.grading_forecast_model_hint()}
            >
              <ChoiceControl
                labelId={forecastId}
                options={forecastItems}
                value={result.forecast_model}
                onChange={(forecast_model) => patch({ forecast_model })}
              />
            </SettingRow>,
          ]
        }
      </SettingsGroup>
      <Categories gradebook={gradebook} />
    </div>
  )
}

type CategoryHandlers = {
  update: (
    category: AssessmentCategory,
    body: { name?: string; color?: string; archived?: boolean },
  ) => void
  onRemove: (category: AssessmentCategory) => void
}

const CategoryContext = createContext<CategoryHandlers | null>(null)

function useCategoryHandlers(): CategoryHandlers {
  const handlers = use(CategoryContext)
  if (!handlers) throw new Error('Category cells render inside the categories table')
  return handlers
}

type CategoryCellProps = CellContext<typeof settingsTableFeatures, AssessmentCategory>

function CategoryColorCell({ row }: CategoryCellProps) {
  const { update } = useCategoryHandlers()
  const category = row.original
  return (
    <ColorPickerButton
      label={`${m.grading_category_color()}: ${categoryName(category)}`}
      value={categoryColorValue(category.color)}
      onChange={(color) => color && update(category, { color })}
    />
  )
}

function CategoryNameCell({ row }: CategoryCellProps) {
  const { update } = useCategoryHandlers()
  const category = row.original
  return (
    <Input
      key={`${category.id}-${category.name}`}
      aria-label={m.grading_category_name()}
      defaultValue={categoryName(category)}
      maxLength={60}
      onBlur={(event) => {
        const name = event.target.value.trim()
        if (name !== '' && name !== categoryName(category)) update(category, { name })
      }}
      className={cn('h-8 w-full', category.archived && 'text-muted-foreground')}
    />
  )
}

function CategoryActiveCell({ row }: CategoryCellProps) {
  const { update } = useCategoryHandlers()
  const category = row.original
  return (
    <Switch
      aria-label={`${m.grading_category_active()}: ${categoryName(category)}`}
      checked={!category.archived}
      onCheckedChange={(active) => update(category, { archived: !active })}
    />
  )
}

function CategoryActionsCell({ row }: CategoryCellProps) {
  const { onRemove } = useCategoryHandlers()
  const category = row.original
  return (
    <RowMenu label={m.grading_category_actions({ name: categoryName(category) })}>
      <MoveMenuItems id={category.id} />
      <DropdownMenuSeparator />
      <DropdownMenuItem variant="destructive" onClick={() => onRemove(category)}>
        <Trash2 aria-hidden />
        {m.grading_category_remove()}
      </DropdownMenuItem>
    </RowMenu>
  )
}

const categoryColumn = createColumnHelper<typeof settingsTableFeatures, AssessmentCategory>()
const categoryColumns = categoryColumn.columns([
  categoryColumn.display({
    id: 'color',
    header: () => m.common_color(),
    cell: CategoryColorCell,
  }),
  categoryColumn.display({
    id: 'name',
    header: () => m.common_name(),
    cell: CategoryNameCell,
  }),
  categoryColumn.display({
    id: 'active',
    header: () => m.grading_category_active(),
    cell: CategoryActiveCell,
  }),
  categoryColumn.display({
    id: 'actions',
    header: () => <span className="sr-only">{m.common_actions()}</span>,
    cell: CategoryActionsCell,
  }),
])

const CATEGORY_COLUMN_CLASS: Record<string, string> = {
  color: 'w-20',
  active: 'w-16 whitespace-nowrap',
  actions: 'w-10',
}

function Categories({ gradebook }: { gradebook: Gradebook }) {
  const queryClient = useQueryClient()
  const [adding, setAdding] = useState(false)
  // A fresh dialog (empty name) each time it opens.
  const [addKey, setAddKey] = useState(0)
  const removing = useDialogTarget<AssessmentCategory>()
  const refresh = () => invalidateGrading(queryClient)
  // A new or renamed category is in the table as the server answers (M00 §4.7).
  const saved = (category: AssessmentCategory) => {
    putInGradebook(queryClient, category.course_id, { categories: [category] })
    refresh()
  }
  const create = useMutation({
    ...gradingCategoryCreateMutation(),
    onError: toastError,
    onSuccess: (category) => {
      saved(category)
      setAdding(false)
    },
  })
  const update = useMutation({
    ...gradingCategoryUpdateMutation(),
    onError: toastError,
    onSuccess: saved,
  })
  const reorder = useMutation({
    ...gradingCategoryReorderMutation(),
    onError: toastError,
    onSettled: refresh,
  })
  const remove = useMutation({
    ...gradingCategoryDeleteMutation(),
    onError: toastError,
    onSuccess: (_data, { path }) => {
      removing.close()
      // Out of the table at once; the assessments it held follow by refetch.
      queryClient.setQueryData<Gradebook>(
        gradingGradebookGetOptions({ path: { course_id: gradebook.course_id } }).queryKey,
        (book) =>
          book && { ...book, categories: book.categories.filter((c) => c.id !== path.category_id) },
      )
      refresh()
    },
  })
  const categories = gradebook.categories.toSorted((a, b) => a.position - b.position)
  const handlers: CategoryHandlers = {
    update: (category, body) => update.mutate({ path: { category_id: category.id }, body }),
    onRemove: removing.show,
  }
  return (
    <SettingsBlock
      searchId="categories"
      title={m.grading_categories()}
      description={m.grading_categories_hint()}
      action={
        <Button
          size="sm"
          onClick={() => {
            setAddKey((k) => k + 1)
            setAdding(true)
          }}
        >
          <Plus aria-hidden />
          {m.grading_category_create()}
        </Button>
      }
    >
      <CategoryContext value={handlers}>
        <SettingsTable
          fill="name"
          label={m.grading_categories()}
          data={categories}
          columns={categoryColumns}
          getRowId={(c) => c.id}
          columnClassName={CATEGORY_COLUMN_CLASS}
          onReorder={(ids) =>
            reorder.mutateAsync({
              path: { course_id: gradebook.course_id },
              body: { category_ids: ids },
            })
          }
          rowName={categoryName}
        />
      </CategoryContext>
      <SettingsNote>{m.grading_category_active_hint()}</SettingsNote>
      <NewCategoryDialog
        key={addKey}
        open={adding}
        onOpenChange={setAdding}
        pending={create.isPending}
        onSubmit={(name) =>
          create.mutate({ path: { course_id: gradebook.course_id }, body: { name } })
        }
      />
      <ConfirmDialog
        {...removing.props}
        title={m.grading_category_remove()}
        description={m.grading_category_remove_confirm({
          name: removing.target ? categoryName(removing.target) : '',
        })}
        confirmLabel={m.grading_category_remove()}
        pending={remove.isPending}
        onConfirm={() =>
          removing.target && remove.mutate({ path: { category_id: removing.target.id } })
        }
      />
    </SettingsBlock>
  )
}
