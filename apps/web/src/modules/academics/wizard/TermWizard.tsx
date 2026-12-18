import type { CourseFields, TermCreateResult } from '@semestra/api-client'
import { academicsTermCreateMutation } from '@semestra/api-client/react-query'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useBlocker, useRouter } from '@tanstack/react-router'
import { Check, TriangleAlert } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { SettingRow, SettingsGroup } from '@/app/settings/rows'
import { useUiPref } from '@/app/ui-pref'
import { toastError } from '@/lib/errors'
import { intl } from '@/lib/format'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/ui/alert-dialog'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/ui/dialog'
import { Field, FieldError, FieldLabel } from '@/ui/field'
import { Input } from '@/ui/input'
import { ScrollArea } from '@/ui/scroll-area'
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
import { termPath } from '../paths'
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

const STEPS = [m.academics_wizard_step_basics, m.academics_wizard_step_courses]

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

type Props = {
  programId: string
  /** `dialog`: "New term" from anywhere in a Program (closes with `onClose`). */
  frame?: 'dialog' | 'embedded'
  onClose?: () => void
  /** Default: open the new term. Onboarding passes its own and has no "Cancel". */
  onCreated?: (result: TermCreateResult) => void
  /** Onboarding: "Add later" beside "Next", leaving the Program without a term. */
  onSkip?: () => void
  /** Onboarding: "Back" (to the step before) in place of "Cancel". */
  onBack?: () => void
  /** Onboarding: what is set up; import sources that need anything else are left out. */
  provides?: ReadonlySet<string>
}

/**
 * Creating a term (M02 §5.6): the term (dates, name, breaks) → its courses (typed, imported or
 * continued), then a single `academics.term.create` from the second step; the button is the
 * confirmation (M00 §4.8), asked about once more only when the term clashes with another. A
 * dialog from every "New term" (`openNewTerm`), embedded in onboarding. The draft is UI state on
 * the server until it is created or discarded, with the imports it brought in.
 */
export function TermWizard(props: Props) {
  // The draft is read before the first render, so the form never starts empty and then fills.
  const [stored, , loaded] = useUiPref<Partial<WizardDraft> | null>(DRAFT_PREF, null, {
    scope: props.programId,
  })
  return loaded ? <Wizard {...props} initial={draftOf(stored)} /> : null
}

function Wizard({
  programId,
  frame = 'embedded',
  onClose,
  onCreated,
  onSkip,
  onBack,
  provides,
  initial: stored,
}: Props & { initial: WizardDraft }) {
  // The draft as the wizard opened (`stored` follows the saves made since).
  const [initial] = useState(stored)
  const id = useId()
  const router = useRouter()
  const queryClient = useQueryClient()
  const program = useProgram(programId).data
  const terms = useTerms(programId).data?.items ?? []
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
  const [draft, setDraft] = useState<WizardDraft>(initial)
  const [touched, setTouched] = useState(false)
  const [open, setOpen] = useState(true)
  const [leaving, setLeaving] = useState(false)
  const [confirming, setConfirming] = useState<TermClash[] | null>(null)
  const [checking, setChecking] = useState(false)
  const done = useRef(false)

  // Saved as it changes; an untouched wizard stores nothing.
  const dirty = isDirty(draft)
  useEffect(() => {
    if (!done.current && (dirty || isDirty(initial)))
      storeDraft(dirty ? storableDraft(draft, new Set(restorableIds.split(' '))) : null)
  }, [draft, dirty, initial, storeDraft, restorableIds])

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

  const blocker = useBlocker({
    shouldBlockFn: () => frame === 'embedded' && !done.current && isDirty(draft),
    enableBeforeUnload: false,
    withResolver: true,
  })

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
  const step = Math.min(draft.step, STEPS.length - 1)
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
      if (onCreated) onCreated(result)
      else {
        setOpen(false)
        router.history.push(termPath(programId, result.term.id))
      }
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
    patch({ step: 1 })
  }

  // Closing with something typed asks first; the draft is already saved, so "Keep draft" only closes.
  const requestClose = () => {
    if (create.isPending) return
    if (!done.current && isDirty(draft)) setLeaving(true)
    else setOpen(false)
  }

  const discard = () => {
    forget()
    void discardImports(sources, programId)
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

  const steps = (
    <ol className="flex items-center gap-2 text-sm" aria-label={m.academics_wizard_steps()}>
      {STEPS.map((title, index) => (
        <li
          key={title()}
          className="flex items-center gap-2"
          aria-current={index === step ? 'step' : undefined}
        >
          <span
            className={cn(
              'flex size-6 items-center justify-center rounded-full text-xs',
              index < step
                ? 'bg-primary text-primary-foreground'
                : index === step
                  ? 'border-2 border-primary font-medium text-primary'
                  : 'border border-border text-muted-foreground',
            )}
          >
            {index < step ? <Check aria-hidden className="size-3.5" /> : index + 1}
          </span>
          <span className={index === step ? 'font-medium' : 'text-muted-foreground'}>
            {title()}
          </span>
          {index < STEPS.length - 1 ? (
            <span aria-hidden className="mx-1 h-px w-8 bg-border" />
          ) : null}
        </li>
      ))}
    </ol>
  )

  const body =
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
          heading={
            frame === 'dialog' ? undefined : (
              <h2 className="font-heading text-lg font-medium">
                {m.academics_wizard_courses_title()}
              </h2>
            )
          }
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
  const leftButton =
    step === 0 ? (
      onBack ? (
        <Button variant="ghost" onClick={onBack}>
          {m.academics_wizard_back()}
        </Button>
      ) : frame === 'dialog' ? (
        <Button variant="ghost" onClick={requestClose}>
          {m.common_cancel()}
        </Button>
      ) : (
        <span />
      )
    ) : (
      <Button variant="ghost" disabled={busy} onClick={() => patch({ step: 0 })}>
        {m.academics_wizard_back()}
      </Button>
    )
  const rightButtons =
    step === 0 ? (
      <div className="flex items-center gap-2">
        {onSkip ? (
          <Button variant="ghost" onClick={onSkip}>
            {m.academics_onboarding_term_later()}
          </Button>
        ) : null}
        <Button onClick={next}>{m.academics_wizard_next()}</Button>
      </div>
    ) : (
      <div className="flex min-w-0 items-center gap-4">
        <span className="truncate text-sm text-muted-foreground">{summary}</span>
        <Button onClick={() => void submit()} disabled={busy}>
          {create.isPending ? m.common_saving() : m.academics_wizard_create()}
        </Button>
      </div>
    )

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

  if (frame === 'dialog') {
    return (
      <Dialog
        open={open}
        onOpenChange={(shown) => !shown && requestClose()}
        onOpenChangeComplete={(shown) => !shown && onClose?.()}
      >
        <DialogContent className="flex h-[min(40rem,calc(100vh-4rem))] flex-col sm:max-w-3xl">
          <DialogHeader className="gap-3">
            <DialogTitle>{m.academics_term_new()}</DialogTitle>
            {steps}
          </DialogHeader>
          <ScrollArea className="-mx-1 min-h-0 flex-1 px-1">{body}</ScrollArea>
          <DialogFooter className="items-center sm:justify-between">
            {leftButton}
            {rightButtons}
          </DialogFooter>
          {confirm}
          <LeaveDialog
            open={leaving}
            onStay={() => setLeaving(false)}
            onDiscard={() => {
              setLeaving(false)
              discard()
              setOpen(false)
            }}
            onKeep={() => {
              setLeaving(false)
              setOpen(false)
            }}
          />
        </DialogContent>
      </Dialog>
    )
  }

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-6">
      {steps}
      {body}
      <div className="mt-auto flex items-center justify-between gap-2 border-t border-border pt-4">
        {leftButton}
        {rightButtons}
      </div>
      {confirm}
      <LeaveDialog
        open={blocker.status === 'blocked'}
        onStay={() => blocker.reset?.()}
        onDiscard={() => {
          discard()
          blocker.proceed?.()
        }}
        onKeep={() => blocker.proceed?.()}
      />
    </div>
  )
}

/** Closing (or leaving onboarding) with something typed: keep the draft, discard it, or stay. */
function LeaveDialog({
  open,
  onStay,
  onDiscard,
  onKeep,
}: {
  open: boolean
  onStay: () => void
  onDiscard: () => void
  onKeep: () => void
}) {
  return (
    <AlertDialog open={open} onOpenChange={(shown) => !shown && onStay()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{m.academics_wizard_leave_title()}</AlertDialogTitle>
          <AlertDialogDescription>{m.academics_wizard_leave_description()}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel variant="ghost">{m.academics_wizard_leave_stay()}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onDiscard}>
            {m.academics_wizard_leave_discard()}
          </AlertDialogAction>
          <AlertDialogAction onClick={onKeep}>{m.academics_wizard_leave_keep()}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
