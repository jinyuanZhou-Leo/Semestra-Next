import type { Course } from '@semestra/api-client'
import { BookOpen, ChevronDown, Import, Plus, Repeat } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { ImportSourceItems } from '@/components/ImportSourceItems'
import { toastError } from '@/lib/errors'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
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
import { FieldError } from '@/ui/field'
import type { TermWizardContext, TermWizardImportSource } from '../types'
import { CourseRowsTable, type WizardRow } from './CourseRowsTable'
import { type DraftRow, filledRows, importedRow, newRowKey, rowsProblems } from './draft'
import { editRow } from './edit-row'

/**
 * The course rows of a term, shared by the term wizard and "Add course → Enter manually": typed
 * rows, rows read in by an import source, and year-long courses of earlier terms the user chose
 * to continue into it (the last two only where the caller passes them). Courses that could
 * continue are offered in a "Continue a year-long course" menu, shown only when there are some.
 */
export function CourseRowsEditor({
  programId,
  heading,
  sources = [],
  quiet,
  rows,
  continuing = [],
  continuable = [],
  touched,
  defaultCredits,
  startDate,
  endDate,
  onRowsChange,
  onContinue,
  onUncontinue,
}: {
  programId: string
  heading?: ReactNode
  /** Without sources there is no "From existing material" menu (the add-course menu has them). */
  sources?: readonly TermWizardImportSource[]
  /** In the term wizard: the table's add button is outline (its primary is "Create term"). */
  quiet?: boolean
  rows: DraftRow[]
  /** Year-long courses chosen to continue into the term. */
  continuing?: Course[]
  /** Year-long courses that could still continue into it. */
  continuable?: Course[]
  touched: boolean
  defaultCredits: number
  /** The term's dates, for imports that read dated items (meetings, deadlines). */
  startDate?: string
  endDate?: string
  onRowsChange: (update: (rows: DraftRow[]) => DraftRow[]) => void
  onContinue?: (courseId: string) => void
  onUncontinue?: (courseId: string) => void
}) {
  const [importing, setImporting] = useState<string | null>(null)
  const context: TermWizardContext = { programId, startDate, endDate }

  const launch = async (source: TermWizardImportSource) => {
    setImporting(source.id)
    try {
      const drafts = await source.launch(context)
      // An import opened again (one waiting for review) brings back what it brought before:
      // its new rows replace those, so nothing is listed twice.
      const from = new Set(drafts.map((d) => d.source?.ref).filter(Boolean))
      onRowsChange((current) => [
        ...filledRows(current).filter(
          (row) =>
            !(row.sourceId === source.id && row.draft?.source && from.has(row.draft.source.ref)),
        ),
        ...drafts.map((d) => importedRow(source.id, d)),
      ])
    } catch (error) {
      toastError(error)
    }
    setImporting(null)
  }

  const addRow = () =>
    onRowsChange((current) => [
      ...current,
      { key: newRowKey(), code: '', title: '', credits: '', yearLong: false },
    ])
  const tableRows: WizardRow[] = [
    ...continuing.map((course) => ({ kind: 'continue' as const, course })),
    ...rows.map((row) => ({ kind: 'draft' as const, row })),
  ]

  const importMenu = (trigger: 'outline' | 'empty') =>
    sources.length > 0 ? (
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="outline"
              size={trigger === 'outline' ? 'sm' : 'default'}
              disabled={importing !== null}
            />
          }
        >
          <Import aria-hidden />
          {importing ? m.common_loading() : m.common_add_from_sources()}
          <ChevronDown aria-hidden data-icon="inline-end" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align={trigger === 'outline' ? 'end' : 'center'} className="w-72">
          <ImportSourceItems
            sources={sources}
            onPick={(source) => void launch(source)}
            titleProps={context}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    ) : null

  const continueMenu = (trigger: 'outline' | 'empty') =>
    continuable.length > 0 ? (
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button variant="outline" size={trigger === 'outline' ? 'sm' : 'default'} />}
        >
          <Repeat aria-hidden />
          {m.academics_course_add_continue()}
          <ChevronDown aria-hidden data-icon="inline-end" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align={trigger === 'outline' ? 'end' : 'center'} className="w-72">
          {continuable.map((course) => (
            <DropdownMenuItem key={course.id} onClick={() => onContinue?.(course.id)}>
              <span className="min-w-0">
                <span className="block truncate">{course.code || course.title}</span>
                {course.code ? (
                  <span className="block truncate text-xs text-muted-foreground">
                    {course.title}
                  </span>
                ) : null}
              </span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    ) : null

  return (
    <section className="space-y-4">
      {heading || tableRows.length > 0 ? (
        <div className="flex min-h-8 items-center justify-between gap-2">
          {heading ?? <span />}
          {tableRows.length > 0 ? (
            <div className="flex items-center gap-2">
              {continueMenu('outline')}
              {importMenu('outline')}
              <Button size="sm" variant={quiet ? 'outline' : 'default'} onClick={addRow}>
                <Plus aria-hidden />
                {m.academics_wizard_add_row()}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {tableRows.length === 0 ? (
        <Empty className="rounded-2xl border border-solid border-border p-6">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <BookOpen aria-hidden />
            </EmptyMedia>
            <EmptyTitle>{m.academics_wizard_courses_empty()}</EmptyTitle>
            <EmptyDescription>
              {sources.length > 0
                ? m.academics_wizard_courses_empty_description()
                : m.academics_wizard_courses_empty_manual()}
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent className="flex-row justify-center">
            <Button onClick={addRow}>
              <Plus aria-hidden />
              {m.academics_wizard_add_row()}
            </Button>
            {continueMenu('empty')}
            {importMenu('empty')}
          </EmptyContent>
        </Empty>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-border">
          <CourseRowsTable
            rows={tableRows}
            programId={programId}
            sources={sources}
            touched={touched}
            defaultCredits={defaultCredits}
            onChange={(key, change) =>
              onRowsChange((current) =>
                current.map((row) => (row.key === key ? editRow(row, change) : row)),
              )
            }
            onRemove={(key) => onRowsChange((current) => current.filter((r) => r.key !== key))}
            onUncontinue={(courseId) => onUncontinue?.(courseId)}
          />
        </div>
      )}
      {touched
        ? rowsProblems(rows, continuing.length).map((problem) => (
            <FieldError key={problem}>{problem}</FieldError>
          ))
        : null}
    </section>
  )
}
