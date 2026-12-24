import type { CourseFields, TermCreateResult } from '@semestra/api-client'
import { academicsTermCreateMutation } from '@semestra/api-client/react-query'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { TriangleAlert } from 'lucide-react'
import { type ReactNode, useEffect, useId, useRef, useState } from 'react'
import { SettingRow, SettingsGroup } from '@/app/settings/rows'
import { useUiPref } from '@/app/ui-pref'
import { toastError } from '@/lib/errors'
import { intl } from '@/lib/format'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/ui/field'
import { Input } from '@/ui/input'
import { Switch } from '@/ui/switch'
import { breakIncomplete, BreaksTable, completeBreaks } from '../components/BreaksTable'
import { DateRangeField } from '../components/DateRangeField'
import {
  checkTermClashes,
  type TermClash,
  TermClashConfirm,
  TermClashHint,
  useTermClashes,
} from '../components/TermClashes'
import { addTerm } from '../cache'
import { invalidateAcademics, useCourses, useProgram, useTerms } from '../queries'
import { runImportCallbacks, useCourseSources } from '../add-courses'
import type { CourseDraft, TermWizardImportSource } from '../types'
import { CourseRowsEditor } from './CourseRowsEditor'
import {
  DRAFT_PREF,
  type DraftRow,
  type WizardDraft,
  continuationCandidates,
  courseFields,
  draftOf,
  filledRows,
  isDirty,
  nextTermMonth,
  previousTerm,
  rowsInvalid,
  rowsToRestore,
  storableDraft,
  suggestTermName,
  withRestored,
} from './draft'

function basicsProblems(draft: WizardDraft) {
  const dated = Boolean(draft.start && draft.end)
  return {
    // The name is suggested from the dates, so without dates only they are asked for.
    name: !dated || draft.name.trim() ? null : m.academics_required(),
    dates: dated ? null : m.academics_required(),
    breaks: breaksProblem(draft),
  }
}

/** The checks `academics.term.create` makes on breaks, shown before the last step. */
function breaksProblem(draft: WizardDraft): string | null {
  // A break started but not finished is never dropped without a word.
  if (draft.breaks.some(breakIncomplete)) return m.academics_break_incomplete()
  const breaks = completeBreaks(draft.breaks).toSorted((a, b) =>
    a.start_date.localeCompare(b.start_date),
  )
  if (draft.start && draft.end) {
    const outside = breaks.some((b) => b.start_date < draft.start || b.end_date > draft.end)
    if (outside) return m.error_academics_break_out_of_range()
  }
  const overlaps = breaks.some((b, i) => {
    const prev = breaks[i - 1]
    return prev !== undefined && b.start_date <= prev.end_date
  })
  return overlaps ? m.error_academics_breaks_overlap() : null
}

/**
 * Lets go of a draft: the imports started for it go too (on discard, and after the term was
 * created, for those whose rows were removed or imported again).
 */
async function discardImports(sources: readonly TermWizardImportSource[], programId: string) {
  await Promise.all(sources.map((source) => source.onDraftDiscarded?.({ programId }))).catch(
    toastError,
  )
}

/** Reads back what a kept draft stores only a reference to, by row key (see `restore`). */
async function restoreRows(
  sources: readonly TermWizardImportSource[],
  rows: readonly (DraftRow & { sourceId: string; draft: CourseDraft })[],
): Promise<Record<string, CourseDraft | null>> {
  const out: Record<string, CourseDraft | null> = {}
  for (const source of sources) {
    const mine = rows.filter((row) => row.sourceId === source.id)
    if (!source.restore || mine.length === 0) continue
    const full = await source.restore(mine.map((row) => row.draft))
    mine.forEach((row, index) => (out[row.key] = full[index] ?? null))
  }
  return out
}

type Options = {
  programId: string
  /** What is set up; import sources that need anything else are left out (onboarding). */
  provides?: ReadonlySet<string>
  /** The draft to open with (`useWizardDraft`). */
  initial: WizardDraft
  /** The term exists, with its courses and what their imports brought. */
  onCreated: (result: TermCreateResult) => void
  /** Beside the courses' buttons, where the frame has no title of its own for the page. */
  coursesHeading?: ReactNode
}

/** The Program's kept draft, or an empty one; null until it is read, so no form starts empty. */
export function useWizardDraft(programId: string): WizardDraft | null {
  const [stored, , loaded] = useUiPref<Partial<WizardDraft> | null>(DRAFT_PREF, null, {
    scope: programId,
  })
  return loaded ? draftOf(stored) : null
}

/**
 * Creating a term (M02 §5.6): the term (dates, name, breaks) → its courses (typed, imported or
 * continued), then a single `academics.term.create` from the second page; the button is the
 * confirmation (M00 §4.8), asked about once more only when the term clashes with another. The
 * draft is UI state on the server until it is created or discarded, with the imports it brought
 * in. This is the wizard without its frame: the "New term" dialog and the onboarding step each
 * put `fields` and their own buttons around it, and render `confirm` beside them.
 */
export function useTermWizard({
  programId,
  provides,
  initial: stored,
  onCreated,
  coursesHeading,
}: Options) {
  // The draft as the wizard opened (`stored` follows the saves made since).
  const [initial] = useState(stored)
  const id = useId()
  const queryClient = useQueryClient()
  const program = useProgram(programId).data
  const termList = useTerms(programId).data?.items
  const terms = termList ?? []
  const courses = useCourses(programId).data?.items ?? []
  const sources = useCourseSources(programId).filter(
    (source) => !provides || !source.requires || provides.has(source.requires),
  )
  const [, storeDraft] = useUiPref<Partial<WizardDraft> | null>(DRAFT_PREF, null, {
    scope: programId,
  })
  // Sources that read a kept draft's rows back (`restore`), by id; a string, so it is stable.
  const restorableIds = sources.flatMap((source) => (source.restore ? [source.id] : [])).join(' ')
  const restorable = new Set(restorableIds.split(' '))
  const [typed, setDraft] = useState<WizardDraft>(initial)
  const [touched, setTouched] = useState(false)
  const [confirming, setConfirming] = useState<TermClash[] | null>(null)
  const [checking, setChecking] = useState(false)
  const done = useRef(false)

  // Saved as it changes; an untouched wizard stores nothing.
  const dirty = isDirty(typed)
  useEffect(() => {
    if (!done.current && (dirty || isDirty(initial)))
      storeDraft(dirty ? storableDraft(typed, new Set(restorableIds.split(' '))) : null)
  }, [typed, dirty, initial, storeDraft, restorableIds])

  // The Program's first term opens with the dates the learning platform has for it. They are what
  // the form shows until the user picks others, not something typed: nothing is saved for them,
  // and closing the wizard does not ask.
  const dateSource = sources.find((source) => source.termDates)
  const suggestion = useQuery({
    queryKey: ['academics', 'term-wizard-dates', programId, dateSource?.id],
    queryFn: () => dateSource?.termDates?.(program!, queryClient) ?? null,
    enabled: program !== undefined && dateSource !== undefined && termList?.length === 0,
    // Read once each time the wizard opens: the platform may be another one by then.
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  })
  const undated = !typed.start && !typed.end
  const suggested = undated ? suggestion.data : null
  // Said only where the platform is known to be set up (`provides`).
  const readingDates = undated && provides !== undefined && suggestion.isFetching
  const draft: WizardDraft = suggested
    ? {
        ...typed,
        start: suggested.start,
        end: suggested.end,
        name: typed.nameEdited ? typed.name : suggestTermName(suggested.start, undefined, []),
      }
    : typed

  // A kept draft's imported rows are read back from their imports; those gone are said so.
  const toRestore = rowsToRestore(initial.rows, restorable)
  const restore = useQuery({
    queryKey: ['academics', 'term-wizard-restore', programId, toRestore.map((row) => row.key)],
    queryFn: () => restoreRows(sources, toRestore),
    enabled: toRestore.length > 0,
    staleTime: Infinity,
  })
  // Until they are read back the rows lack what the import brought: no creating before.
  const restoring = toRestore.length > 0 && !restore.isSuccess
  const rows = withRestored(draft.rows, restore.data ?? {})
  const lost = filledRows(draft.rows).filter((row) => restore.data?.[row.key] === null)

  const patch = (next: Partial<WizardDraft>) => setDraft((current) => ({ ...current, ...next }))
  const setDates = (start: string, end: string) =>
    patch({
      start,
      end,
      ...(draft.nameEdited
        ? {}
        : {
            name: suggestTermName(
              start,
              previousTerm(terms, start),
              terms.map((t) => t.name),
            ),
          }),
    })

  // A draft saved by the three-step wizard may still be on its last step.
  const step = Math.min(draft.step, 1)
  const candidates = continuationCandidates(terms, courses, draft.start)
  const continueIds = candidates.filter((c) => draft.continueIds.includes(c.id)).map((c) => c.id)
  const filled = filledRows(rows)
  const problems = basicsProblems(draft)
  const defaultCredits = program?.default_course_credits ?? 0.5
  const datesError = touched ? problems.dates : null
  const nameError = touched ? problems.name : null
  const breaks = completeBreaks(draft.breaks)
  const clashes = useTermClashes(programId, {
    name: draft.name,
    start: draft.start,
    end: draft.end,
  })

  const forget = () => {
    done.current = true
    storeDraft(null)
  }

  const create = useMutation({
    ...academicsTermCreateMutation(),
    onError: toastError,
    onSuccess: async (result) => {
      forget()
      await runImportCallbacks(sources, rows, result.course_ids)
      await discardImports(sources, programId)
      // The term's page reads the list of terms: it opens with the new term already in it.
      addTerm(queryClient, result.term)
      invalidateAcademics(queryClient)
      onCreated(result)
    },
  })

  const save = () => {
    const body: CourseFields[] = filled.map(courseFields)
    create.mutate({
      path: { program_id: programId },
      body: {
        name: draft.name.trim(),
        start_date: draft.start,
        end_date: draft.end,
        breaks,
        count_break_weeks: draft.countBreakWeeks,
        courses: body,
        continue_course_ids: continueIds,
      },
    })
  }

  const submit = async () => {
    if (rowsInvalid(rows)) {
      setTouched(true)
      return
    }
    // Checked again as it is saved: the hint may be a moment behind, or another term was made.
    setChecking(true)
    const found = await checkTermClashes(programId, {
      name: draft.name,
      start: draft.start,
      end: draft.end,
    }).catch(() => [])
    setChecking(false)
    if (found.length > 0) setConfirming(found)
    else save()
  }

  const next = () => {
    setTouched(true)
    if (problems.name || problems.dates || problems.breaks) return
    setTouched(false)
    // Going on takes the suggested dates (and the name they gave) as the user's.
    patch({ step: 1, start: draft.start, end: draft.end, name: draft.name })
  }

  const summary = [
    draft.name.trim(),
    filled.length > 0 || continueIds.length > 0
      ? m.academics_wizard_summary_courses({ count: filled.length })
      : m.academics_wizard_summary_no_courses(),
    ...(continueIds.length > 0
      ? [m.academics_wizard_summary_continuing({ count: continueIds.length })]
      : []),
  ].join(' · ')

  const fields =
    step === 0 ? (
      <section className="space-y-6">
        <div className="space-y-3">
          <div className="grid items-start gap-4 sm:grid-cols-2">
            <Field data-invalid={datesError ? true : undefined}>
              <FieldLabel htmlFor={`${id}-dates`}>{m.academics_term_dates()}</FieldLabel>
              <DateRangeField
                id={`${id}-dates`}
                className="w-full"
                start={draft.start}
                end={draft.end}
                weeks
                holidays={breaks.map((b) => ({ start: b.start_date, end: b.end_date }))}
                placeholder={m.academics_term_dates_placeholder()}
                defaultMonth={nextTermMonth(terms)}
                invalid={Boolean(datesError)}
                describedBy={
                  [
                    datesError ? `${id}-dates-error` : null,
                    clashes.length > 0 ? `${id}-clashes` : null,
                  ]
                    .filter(Boolean)
                    .join(' ') || undefined
                }
                onChange={setDates}
              />
              {datesError ? <FieldError id={`${id}-dates-error`}>{datesError}</FieldError> : null}
              {suggested || readingDates ? (
                <FieldDescription>
                  {suggested
                    ? m.academics_wizard_dates_from({ source: suggested.from })
                    : m.academics_wizard_dates_reading()}
                </FieldDescription>
              ) : null}
            </Field>
            <Field data-invalid={nameError ? true : undefined}>
              <FieldLabel htmlFor={`${id}-name`}>{m.academics_term_name()}</FieldLabel>
              <Input
                id={`${id}-name`}
                aria-invalid={nameError ? true : undefined}
                aria-describedby={nameError ? `${id}-name-error` : undefined}
                placeholder={draft.start ? undefined : m.academics_term_name_after_dates()}
                value={draft.name}
                onChange={(event) => patch({ name: event.target.value, nameEdited: true })}
              />
              {nameError ? <FieldError id={`${id}-name-error`}>{nameError}</FieldError> : null}
            </Field>
          </div>
          <TermClashHint id={`${id}-clashes`} clashes={clashes} />
        </div>
        <BreaksTable
          value={draft.breaks}
          onChange={(value) => patch({ breaks: value })}
          min={draft.start || undefined}
          max={draft.end || undefined}
          quiet
          showErrors={touched}
        >
          {touched && problems.breaks ? <FieldError>{problems.breaks}</FieldError> : null}
        </BreaksTable>
        {draft.breaks.length > 0 ? (
          <SettingsGroup>
            <SettingRow
              label={m.academics_term_count_break_weeks()}
              description={m.academics_term_count_break_weeks_hint()}
            >
              {(labelId) => (
                <Switch
                  aria-labelledby={labelId}
                  checked={draft.countBreakWeeks}
                  onCheckedChange={(on) => patch({ countBreakWeeks: on })}
                />
              )}
            </SettingRow>
          </SettingsGroup>
        ) : null}
      </section>
    ) : (
      <div className="flex flex-col gap-3">
        {restore.isError ? (
          <p role="alert" className="flex items-center gap-1.5 text-sm text-destructive">
            <TriangleAlert aria-hidden className="size-4 shrink-0" />
            <span>{m.academics_wizard_restore_failed()}</span>
            <Button
              variant="link"
              size="sm"
              className="h-auto p-0"
              onClick={() => void restore.refetch()}
            >
              {m.common_retry()}
            </Button>
          </p>
        ) : null}
        {lost.length > 0 ? (
          <p className="flex items-start gap-1.5 text-sm text-muted-foreground">
            <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
            <span>
              {m.academics_wizard_import_lost({
                courses: intl(Intl.ListFormat, { type: 'conjunction' }).format(
                  lost.map((row) => row.code.trim() || row.title.trim()),
                ),
              })}
            </span>
          </p>
        ) : null}
        <CourseRowsEditor
          programId={programId}
          heading={coursesHeading}
          sources={sources}
          quiet
          rows={draft.rows}
          continuing={candidates.filter((c) => draft.continueIds.includes(c.id))}
          continuable={candidates.filter((c) => !draft.continueIds.includes(c.id))}
          touched={touched}
          defaultCredits={defaultCredits}
          startDate={draft.start || undefined}
          endDate={draft.end || undefined}
          onRowsChange={(update) =>
            setDraft((current) => ({ ...current, rows: update(current.rows) }))
          }
          onContinue={(courseId) => patch({ continueIds: [...draft.continueIds, courseId] })}
          onUncontinue={(courseId) =>
            patch({ continueIds: draft.continueIds.filter((cid) => cid !== courseId) })
          }
        />
      </div>
    )

  const busy = create.isPending || checking || restoring

  const confirm = (
    <TermClashConfirm
      clashes={confirming ?? []}
      open={confirming !== null}
      title={m.academics_term_clash_create_title()}
      action={m.academics_term_clash_create()}
      onOpenChange={(shown) => !shown && setConfirming(null)}
      onConfirm={() => {
        setConfirming(null)
        save()
      }}
    />
  )

  return {
    page: step === 0 ? ('term' as const) : ('courses' as const),
    fields,
    summary,
    confirm,
    /** To the courses, when the term's fields hold. */
    next,
    back: () => {
      if (!busy) patch({ step: 0 })
    },
    submit: () => void submit(),
    saving: create.isPending,
    /** Not to be left or submitted now. */
    busy,
    /** Whether leaving would lose anything worth asking about. */
    dirty: () => !done.current && isDirty(typed),
    discard: () => {
      forget()
      void discardImports(sources, programId)
    },
  }
}
