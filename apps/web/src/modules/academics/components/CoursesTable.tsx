import type { Course } from '@semestra/api-client'
import {
  academicsCourseDeleteMutation,
  academicsCourseUpdateMutation,
} from '@semestra/api-client/react-query'
import { FlexRender, type Row, type SortingState } from '@tanstack/react-table'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { BookOpen, ChevronDown, Pin, PinOff, SearchX, Settings, Trash2 } from 'lucide-react'
import { createContext, memo, use, useState } from 'react'
import { SortableHead } from '@/components/SortableHead'
import { useExtensions } from '@/app/registry'
import { RowMenu } from '@/app/settings/SettingsTable'
import { useSettingsDialog } from '@/app/settings/use-settings-dialog'
import { useUiPref } from '@/app/ui-pref'
import { Loading } from '@/components/AsyncBoundary'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { HistoryLink } from '@/components/HistoryLink'
import {
  RowSelectionContext,
  SelectAllCheckbox,
  SelectCheckbox,
  useRowSelected,
  useRowSelection,
} from '@/components/row-selection'
import { useDialogTarget } from '@/lib/dialog-target'
import { toastError } from '@/lib/errors'
import { formatCredits, intl } from '@/lib/format'
import { cn } from '@/lib/utils'
import { SearchInput } from '@/components/SearchInput'
import {
  sortableFeatures,
  useSortableTable,
  sortableColumnHelper,
  type SortableCellProps,
} from '@/lib/sortable-table'
import { type SortValue } from '@/lib/sort-value'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/ui/dropdown-menu'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/ui/empty'
import { Input } from '@/ui/input'
import { SelectionToolbar } from '@/components/SelectionToolbar'
import { Popover, PopoverContent, PopoverTrigger } from '@/ui/popover'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/ui/select'
import { Table, TableBody, TableCell, TableHeader, TableRow } from '@/ui/table'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/tooltip'
import { courseColor } from '../color'
import { DeleteCourseDialog } from './DeleteCourseDialog'
import { coursePath } from '../paths'
import { type Pin as PinRef, usePins } from '../pins'
import { putCourses } from '../cache'
import { invalidateAcademics, useColumnData, useTerms } from '../queries'
import { operation, removeFromLists } from '@/app/cache-lists'
import { COURSE_COLUMNS, type CourseColumn } from '../types'

const features = sortableFeatures

/**
 * A row of the table: the course, and the sort keys that depend on more than the course (where
 * its first term sits in the list, the values of the columns other modules add), by column id.
 *
 * Those keys are worked out with the rows, not read from outside in the column accessors: Table v9
 * keeps each row's values until `data` changes, so an accessor that read the terms or another
 * module's data would keep sorting by the old values when only those changed (the terms
 * reordered, grades arriving after the courses). Here the rows are new whenever their keys are.
 */
type CourseEntry = { course: Course; sortKeys: Readonly<Record<string, SortValue | undefined>> }

const column = sortableColumnHelper<CourseEntry>()

const indexOrNone = (index: number) => (index < 0 ? undefined : index)

/**
 * The cells live at module level and read what they need from this context: a cell defined
 * inside the component would be a new function on every render, and `FlexRender` would remount
 * it, which drops keyboard focus from the checkbox or pin button that was just used.
 */
type CellProps = SortableCellProps<CourseEntry>

type TableState = {
  programId: string
  isPinned: (pin: PinRef) => boolean
  togglePin: (pin: PinRef) => void
  openCourse: (course: Course) => void
  openSettings: (course: Course) => void
  askDelete: (course: Course) => void
  termSpan: (course: Course) => string
  extensions: ReadonlyMap<string, CourseColumn>
  columnData: ReadonlyMap<string, unknown>
  /** The cell classes of a column (alignment, width, when it hides). */
  columnClass: (columnId: string) => string
}

const TableContext = createContext<TableState | null>(null)

function useTableState(): TableState {
  const state = use(TableContext)
  if (!state) throw new Error('CoursesTable cells must render inside CoursesTable')
  return state
}

function SelectAllHeader() {
  return <SelectAllCheckbox label={m.academics_select_all()} />
}

function SelectCell({ row }: CellProps) {
  return (
    <SelectCheckbox
      ids={[row.original.course.id]}
      label={m.academics_select_course({
        name: row.original.course.code || row.original.course.title,
      })}
    />
  )
}

function CodeCell({ row }: CellProps) {
  const { isPinned } = useTableState()
  return (
    <span className="flex max-w-48 items-center gap-2 font-medium whitespace-nowrap">
      <span
        aria-hidden
        className="size-2.5 shrink-0 rounded-full"
        style={{ backgroundColor: courseColor(row.original.course) }}
      />
      {/* Codes from an LMS can be a whole sentence; the full code is in the tooltip. */}
      <span className="truncate" title={row.original.course.code ?? undefined}>
        {row.original.course.code || '—'}
      </span>
      {isPinned({ kind: 'course', id: row.original.course.id }) ? (
        <Tooltip>
          <TooltipTrigger render={<span className="shrink-0 text-muted-foreground" />}>
            <Pin aria-hidden className="size-3" />
            <span className="sr-only">{m.academics_pinned()}</span>
          </TooltipTrigger>
          <TooltipContent>{m.academics_pinned()}</TooltipContent>
        </Tooltip>
      ) : null}
    </span>
  )
}

function TitleCell({ row }: CellProps) {
  const { programId } = useTableState()
  return (
    <HistoryLink
      href={coursePath(programId, row.original.course.id)}
      onClick={(event) => event.stopPropagation()}
      title={row.original.course.title}
      className="line-clamp-2 hover:underline"
    >
      {row.original.course.title}
    </HistoryLink>
  )
}

const SubjectCell = ({ row }: CellProps) => row.original.course.subject_code || '—'

function CreditsCell({ row }: CellProps) {
  return <span className="tabular-nums">{formatCredits(row.original.course.credits)}</span>
}

function TermsCell({ row }: CellProps) {
  const { termSpan } = useTableState()
  return <span className="whitespace-nowrap">{termSpan(row.original.course)}</span>
}

const GpaCell = ({ row }: CellProps) =>
  row.original.course.include_in_gpa ? m.academics_yes() : m.academics_no()

function ExtensionCell({ row, column: col }: CellProps) {
  const { extensions, columnData } = useTableState()
  const extensionId = col.id.slice('ext:'.length)
  return extensions.get(extensionId)?.cell(row.original.course, columnData.get(extensionId))
}

const ActionsHeader = () => <span className="sr-only">{m.common_actions()}</span>

function ActionsCell({ row }: CellProps) {
  const { isPinned, togglePin, openSettings, askDelete } = useTableState()
  const course = row.original.course
  const pin: PinRef = { kind: 'course', id: course.id }
  const pinned = isPinned(pin)
  return (
    <RowMenu label={m.terms_courses_course_actions({ name: course.code || course.title })}>
      <DropdownMenuItem onClick={() => togglePin(pin)}>
        {pinned ? <PinOff aria-hidden /> : <Pin aria-hidden />}
        {pinned ? m.academics_unpin() : m.academics_pin()}
      </DropdownMenuItem>
      <DropdownMenuItem onClick={() => openSettings(course)}>
        <Settings aria-hidden />
        {m.academics_course_settings()}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem variant="destructive" onClick={() => askDelete(course)}>
        <Trash2 aria-hidden />
        {m.academics_course_delete()}
      </DropdownMenuItem>
    </RowMenu>
  )
}

const ALL = '__all__'

/**
 * The actions column sticks to the right edge, so it needs an opaque background that matches what
 * it covers: the header's and a hovered row's `bg-muted/50` over the page background (blended
 * in sRGB, like the browser composites), and a selected row's `bg-muted`, which wins over hover.
 * A 1px shadow on its left separates it from the columns scrolling under it without changing
 * its width. Written out in full so Tailwind sees the class names.
 */
const STICKY_END_HEAD =
  'sticky right-0 bg-[color-mix(in_srgb,var(--color-muted)_50%,var(--color-background))] shadow-[-1px_0_0_var(--color-border)]'
const STICKY_END_CELL =
  'sticky right-0 bg-background shadow-[-1px_0_0_var(--color-border)] [tr:hover:not([data-state=selected])>&]:bg-[color-mix(in_srgb,var(--color-muted)_50%,var(--color-background))] [tr[data-state=selected]>&]:bg-muted'

/**
 * One course's row. Memoized, and it reads whether it is checked itself: checking a row renders
 * that row and its checkbox again (and the header's and the toolbar's count), not the table.
 */
const CourseRow = memo(function CourseRow({ row }: { row: Row<typeof features, CourseEntry> }) {
  const { openCourse, columnClass } = useTableState()
  const selected = useRowSelected(row.id)
  return (
    <TableRow
      data-state={selected ? 'selected' : undefined}
      onClick={(event) => {
        // Menus render in a portal, but their clicks still bubble through React to here.
        const target = event.target as HTMLElement
        if (!event.currentTarget.contains(target)) return
        if (target.closest('button,a,input,[role=checkbox]')) return
        openCourse(row.original.course)
      }}
      className="cursor-pointer"
    >
      {row.getAllCells().map((cell) => (
        // The row's click is a mouse shortcut; the title link is the accessible way in.
        // oxlint-disable-next-line jsx-a11y/control-has-associated-label
        <TableCell
          key={cell.id}
          className={cn(
            'py-2 whitespace-normal',
            columnClass(cell.column.id),
            cell.column.id === 'actions' && STICKY_END_CELL,
          )}
        >
          <FlexRender cell={cell} />
        </TableCell>
      ))}
    </TableRow>
  )
})

/** One after the other, stopping at the first failure. */
async function runInOrder(ids: readonly string[], action: (id: string) => Promise<unknown>) {
  for (const id of ids) await action(id)
}

/**
 * The Program's courses as a table (M02 §5.3): search, filters, sorting, pinning and batch changes.
 * With `termId` it shows that term's courses only, without the term column; which term is shown
 * is chosen in the page's list, not here.
 */
export function CoursesTable({
  programId,
  courses,
  termId,
}: {
  programId: string
  courses: Course[]
  termId?: string
}) {
  const router = useRouter()
  const settings = useSettingsDialog()
  const queryClient = useQueryClient()
  const terms = useTerms(programId).data?.items ?? []
  const extensions = useExtensions<CourseColumn>(COURSE_COLUMNS)
  const { data: columnData, pending: columnsPending } = useColumnData(extensions, programId)
  const [sorting, setSorting] = useUiPref<SortingState>('academics.courses_sort', [])
  const lockTerm = termId !== undefined
  const { isPinned, toggle: togglePin } = usePins(programId)
  const [subjectFilter, setSubjectFilter] = useState(ALL)
  const [search, setSearch] = useState('')
  /** The chosen option of each column's filter dropdown, by column id. */
  const [columnFilters, setColumnFilters] = useState<Readonly<Record<string, string>>>({})
  // The rows a batch delete was asked for, kept while its dialog fades out.
  const deleting = useDialogTarget<readonly string[]>()
  const deletingCourse = useDialogTarget<Course>()
  const [busy, setBusy] = useState(false)
  // Each course of a batch shows its change as its request is answered (M00 §4.7).
  const update = useMutation({
    ...academicsCourseUpdateMutation(),
    onSuccess: (course) => putCourses(queryClient, [course]),
  })
  const remove = useMutation({
    ...academicsCourseDeleteMutation(),
    onSuccess: (_data, { path }) =>
      removeFromLists(queryClient, operation('academicsCourseList'), [path.course_id]),
  })

  const inScope = lockTerm ? courses.filter((c) => termId && c.term_ids.includes(termId)) : courses
  const termName = (id: string) => terms.find((t) => t.id === id)?.name ?? ''
  // Every term it is in, not a range: a term between them may not have it (M02 §2).
  const termSpan = (course: Course) =>
    intl(Intl.ListFormat, { type: 'conjunction', style: 'narrow' }).format(
      course.term_ids.map(termName),
    )
  const subjects = [...new Set(inScope.map((c) => c.subject_code).filter(Boolean))].toSorted()
  // One dropdown per column that contributes filters; options that say they are unavailable
  // (e.g. GPA thresholds while GPA is hidden) are neither offered nor applied.
  const filterGroups = extensions
    .map((col) => {
      const data = columnData.get(col.id)
      const options = (col.filter ?? []).filter((f) => f.available?.(data) ?? true)
      return { id: col.id, label: col.header(), data, options }
    })
    .filter((group) => group.options.length > 0)
  const needle = search.trim().toLowerCase().replaceAll(/\s+/g, '')

  const visible = inScope.filter((course) => {
    if (subjectFilter !== ALL && course.subject_code !== subjectFilter) return false
    if (needle) {
      const haystack = [course.code, course.alias, course.title]
        .map((t) => (t ?? '').toLowerCase().replaceAll(/\s+/g, ''))
        .join('\n')
      if (!haystack.includes(needle)) return false
    }
    return filterGroups.every((group) => {
      const option = group.options.find((f) => f.id === columnFilters[group.id])
      return !option || option.test(course, group.data)
    })
  })
  // A column that would be all "—" in this term (GPA before anything is finished) is left out.
  const decidesItsPlace = (ext: CourseColumn) => lockTerm && ext.hasValue !== undefined
  // Until such a column's data is here, whether it shows is unknown: wait rather than add it late.
  const waiting = extensions.some((ext) => decidesItsPlace(ext) && columnsPending.has(ext.id))
  const shownExtensions = extensions.filter(
    (ext) =>
      !decidesItsPlace(ext) ||
      inScope.some((course) => ext.hasValue?.(course, columnData.get(ext.id))),
  )
  const rows = visible.map((course): CourseEntry => ({
    course,
    sortKeys: {
      // By the first term, in the list's order (a course in no term has none).
      terms: indexOrNone(terms.findIndex((t) => t.id === course.term_ids[0])),
      ...Object.fromEntries(
        shownExtensions.map((ext) => [
          `ext:${ext.id}`,
          ext.sortValue?.(course, columnData.get(ext.id)) ?? undefined,
        ]),
      ),
    },
  }))
  const numeric = new Set([
    'credits',
    ...extensions.filter((ext) => ext.numeric).map((ext) => `ext:${ext.id}`),
  ])
  /**
   * Where each column sits: numbers against the right; the title takes the width left over and
   * truncates; subject and "counts toward GPA" make way first when the content area narrows
   * (the Sem panel open), so the grades stay in view without scrolling.
   */
  const columnClass = (id: string) =>
    cn(
      numeric.has(id) && 'text-right',
      id === 'title' && 'w-full min-w-40',
      (id === 'subject' || id === 'gpa') && 'hidden @page-xl/main:table-cell',
    )

  const tableState: TableState = {
    programId,
    isPinned,
    togglePin,
    openCourse: (course) => router.history.push(coursePath(programId, course.id)),
    openSettings: (course) => settings.open({ level: 'course', scope: course.id }),
    askDelete: deletingCourse.show,
    termSpan,
    extensions: new Map(extensions.map((ext) => [ext.id, ext])),
    columnData,
    columnClass,
  }

  const columns = column.columns([
    column.display({
      id: 'select',
      header: SelectAllHeader,
      cell: SelectCell,
      enableSorting: false,
    }),
    column.accessor(({ course }) => course.code || undefined, {
      id: 'code',
      header: m.academics_course_code(),
      cell: CodeCell,
    }),
    column.accessor(({ course }) => course.title, {
      id: 'title',
      header: m.academics_course_title(),
      cell: TitleCell,
    }),
    column.accessor(({ course }) => course.subject_code || undefined, {
      id: 'subject',
      header: m.academics_course_subject(),
      cell: SubjectCell,
    }),
    column.accessor(({ course }) => course.credits, {
      id: 'credits',
      header: m.academics_course_credits(),
      cell: CreditsCell,
    }),
    ...(lockTerm
      ? []
      : [
          column.accessor(({ sortKeys }) => sortKeys.terms, {
            id: 'terms',
            header: m.academics_course_terms(),
            sortDescFirst: false,
            cell: TermsCell,
          }),
        ]),
    column.accessor(({ course }) => (course.include_in_gpa ? 1 : 0), {
      id: 'gpa',
      header: m.academics_course_in_gpa(),
      cell: GpaCell,
    }),
    ...shownExtensions.map(({ id, header, sortValue, canSort }) =>
      // Only a column with an accessor can sort (Table v9); the others are display columns.
      sortValue
        ? column.accessor(({ sortKeys }) => sortKeys[`ext:${id}`], {
            id: `ext:${id}`,
            header: header(),
            cell: ExtensionCell,
            enableSorting: canSort?.(columnData.get(id)) ?? true,
          })
        : column.display({
            id: `ext:${id}`,
            header: header(),
            cell: ExtensionCell,
            enableSorting: false,
          }),
    ),
    column.display({
      id: 'actions',
      header: ActionsHeader,
      cell: ActionsCell,
      enableSorting: false,
    }),
  ])

  const selection = useRowSelection(visible.map((c) => c.id))
  const table = useSortableTable({
    columns,
    data: rows,
    getRowId: ({ course }) => course.id,
    state: { sorting },
    onSortingChange: (updater) =>
      setSorting(typeof updater === 'function' ? updater(sorting) : updater),
  })

  // The checked rows are read when an action runs: the table does not render on every check.
  const runBatch = async (ids: readonly string[], action: (id: string) => Promise<unknown>) => {
    setBusy(true)
    await runInOrder(ids, action).catch(toastError)
    setBusy(false)
    invalidateAcademics(queryClient)
  }
  const setGpa = (include: boolean) =>
    runBatch(selection.selected(), (id) =>
      update.mutateAsync({ path: { course_id: id }, body: { include_in_gpa: include } }),
    )

  if (lockTerm && inScope.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <BookOpen aria-hidden />
          </EmptyMedia>
          <EmptyTitle>{m.terms_courses_term_empty()}</EmptyTitle>
          <EmptyDescription>{m.terms_courses_term_empty_description()}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    )
  }

  if (waiting) return <Loading />

  return (
    <TableContext value={tableState}>
      <RowSelectionContext value={selection}>
        <div className="space-y-3">
          <SelectionToolbar
            countLabel={(count) => m.academics_selected_count({ count })}
            label={m.academics_batch_actions()}
            actions={
              <>
                <CreditsPopover
                  disabled={busy}
                  onApply={(credits) =>
                    runBatch(selection.selected(), (id) =>
                      update.mutateAsync({ path: { course_id: id }, body: { credits } }),
                    )
                  }
                />
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={<Button size="sm" variant="outline" disabled={busy} />}
                  >
                    {m.academics_course_in_gpa()}
                    <ChevronDown aria-hidden data-icon="inline-end" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onClick={() => void setGpa(true)}>
                      {m.academics_batch_include_gpa()}
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => void setGpa(false)}>
                      {m.academics_batch_exclude_gpa()}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={busy}
                  onClick={() => deleting.show(selection.selected())}
                >
                  {m.academics_batch_delete()}
                </Button>
              </>
            }
          >
            <SearchInput
              className="w-64"
              label={m.academics_courses_search()}
              value={search}
              onValueChange={setSearch}
            />
            <Filters
              subjects={subjects}
              subject={subjectFilter}
              onSubjectChange={setSubjectFilter}
              groups={filterGroups}
              chosen={columnFilters}
              onChosenChange={setColumnFilters}
            />
          </SelectionToolbar>

          {/*
          The rounded box only clips; the table scrolls inside it (the `Table` container). When
          the columns do not fit, the actions column stays at the right edge so a row still visibly
          ends at the border instead of being cut off mid-cell.
        */}
          <div className="overflow-hidden rounded-2xl border border-border">
            <Table>
              <TableHeader className="bg-muted/50">
                {table.getHeaderGroups().map((group) => (
                  <TableRow key={group.id} className="hover:bg-transparent">
                    {group.headers.map((h) => (
                      <SortableHead
                        key={h.id}
                        column={h.column}
                        className={cn(
                          'h-auto py-2',
                          columnClass(h.column.id),
                          h.column.id === 'select' && 'w-10',
                          h.column.id === 'actions' && STICKY_END_HEAD,
                        )}
                        buttonClassName={numeric.has(h.column.id) ? 'ml-0 -mr-2' : undefined}
                      >
                        <table.FlexRender header={h} />
                      </SortableHead>
                    ))}
                  </TableRow>
                ))}
              </TableHeader>
              <TableBody>
                {table.getRowModel().rows.map((row) => (
                  <CourseRow key={row.id} row={row} />
                ))}
              </TableBody>
            </Table>
            {visible.length === 0 ? (
              <Empty className="border-0">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <SearchX aria-hidden />
                  </EmptyMedia>
                  <EmptyTitle>{m.academics_courses_no_match()}</EmptyTitle>
                </EmptyHeader>
                <EmptyContent>
                  <Button
                    variant="outline"
                    onClick={() => {
                      setSubjectFilter(ALL)
                      setSearch('')
                      setColumnFilters({})
                    }}
                  >
                    {m.common_clear_filters()}
                  </Button>
                </EmptyContent>
              </Empty>
            ) : null}
          </div>

          {deletingCourse.target ? (
            <DeleteCourseDialog course={deletingCourse.target} {...deletingCourse.props} />
          ) : null}
          <ConfirmDialog
            {...deleting.props}
            title={m.academics_batch_delete_title({ count: deleting.target?.length ?? 0 })}
            description={`${m.academics_course_delete_description()} ${m.academics_cannot_undo()}`}
            confirmLabel={m.academics_batch_delete()}
            pending={busy}
            onConfirm={() =>
              void runBatch(deleting.target ?? [], (id) =>
                remove.mutateAsync({ path: { course_id: id } }),
              ).then(() => {
                deleting.close()
                selection.clear()
              })
            }
          />
        </div>
      </RowSelectionContext>
    </TableContext>
  )
}

type FilterGroup = {
  id: string
  label: string
  data: unknown
  options: NonNullable<CourseColumn['filter']>
}

/**
 * The toolbar's dropdowns: subject, then one per column that contributes filters.
 *
 * Its own component for the React Compiler: `CoursesTable` must hand the table the same
 * `rows` until the courses, filters or sort keys change, or every row renders again. Written inline,
 * this JSX would hand `subjects` and `filterGroups` to functions the compiler cannot see into
 * (`group.options.map`, `f.label(group.data)`) after `useRowSelection`/`useTable`, so their
 * mutable range would reach across those hooks; values that live across a hook call are not
 * memoized, and `rows`, worked out from `filterGroups`, would be made anew on every render.
 * Passed as props, they are only read in the table's body. `terms-courses.test.tsx` checks it.
 */
function Filters({
  subjects,
  subject,
  onSubjectChange,
  groups,
  chosen,
  onChosenChange,
}: {
  subjects: readonly string[]
  subject: string
  onSubjectChange: (subject: string) => void
  groups: readonly FilterGroup[]
  chosen: Readonly<Record<string, string>>
  onChosenChange: (chosen: Readonly<Record<string, string>>) => void
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <FilterSelect
        label={m.academics_filter_subject()}
        value={subject}
        onChange={onSubjectChange}
        options={subjects.map((s) => ({ value: s, label: s }))}
        allLabel={m.academics_filter_all_subjects()}
      />
      {groups.map((group) => (
        <FilterSelect
          key={group.id}
          label={group.label}
          value={chosen[group.id] ?? ALL}
          onChange={(next) => onChosenChange({ ...chosen, [group.id]: next })}
          options={group.options.map((f) => ({ value: f.id, label: f.label(group.data) }))}
          allLabel={m.academics_filter_any_column({ column: group.label })}
        />
      ))}
    </div>
  )
}

function FilterSelect({
  label,
  value,
  onChange,
  options,
  allLabel,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  options: { value: string; label: string }[]
  allLabel: string
}) {
  const items = [{ value: ALL, label: allLabel }, ...options]
  return (
    <Select value={value} items={items} onValueChange={(next) => onChange(String(next ?? ALL))}>
      <SelectTrigger aria-label={label} className="w-36">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  )
}

function CreditsPopover({
  disabled,
  onApply,
}: {
  disabled: boolean
  onApply: (credits: number) => void
}) {
  const [open, setOpen] = useState(false)
  const [value, setValue] = useState('')
  const n = Number(value)
  const valid = value.trim() !== '' && n >= 0 && n <= 100
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<Button size="sm" variant="outline" disabled={disabled} />}>
        {m.academics_batch_set_credits()}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-56">
        <form
          className="flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (!valid) return
            onApply(n)
            setOpen(false)
          }}
        >
          <Input
            type="number"
            inputMode="decimal"
            step="any"
            min={0}
            aria-label={m.academics_course_credits()}
            value={value}
            onChange={(event) => setValue(event.target.value)}
          />
          <Button type="submit" size="sm" disabled={!valid}>
            {m.academics_apply()}
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  )
}
