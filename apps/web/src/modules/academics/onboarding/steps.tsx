import type { Term } from '@semestra/api-client'
import {
  academicsProgramCreateMutation,
  academicsProgramListOptions,
  academicsProgramUpdateMutation,
  accountProfileGetQueryKey,
  accountProfileUpdateMutation,
} from '@semestra/api-client/react-query'
import { ProfileUpdateInputBodySchema } from '@semestra/api-client/schemas'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { CalendarRange, GraduationCap } from 'lucide-react'
import { type SubmitEvent, useId, useState } from 'react'
import { serverQueryData } from '@/app/kept-queries'
import { type AppLocale, useLocale } from '@/app/locale'
import { useSetTheme, useUpdatePreferences } from '@/app/preferences'
import { useExtensions } from '@/app/registry'
import { ChoiceControl } from '@/app/settings/choice'
import { SettingRow, SettingsGroup } from '@/app/settings/rows'
import { useSettingsDialog } from '@/app/settings/use-settings-dialog'
import { useTheme } from '@/app/theme'
import { THEME_OPTIONS } from '@/app/theme-options'
import { cachedUiPref, flushUiPrefs, refetchUiPrefs, saveUiPref, useUiPref } from '@/app/ui-pref'
import { toastError } from '@/lib/errors'
import { focusOnMount } from '@/lib/focus'
import { formatDate } from '@/lib/format'
import { useAuth } from '@/modules/auth/useAuth'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { FieldError } from '@/ui/field'
import { Input } from '@/ui/input'
import { ProgramForm, type ProgramFormValues } from '../components/ProgramForm'
import { putProgram } from '../cache'
import { emptyProgram, programDraftOf } from '../program-draft'
import { invalidateAcademics, usePrograms, useTerms } from '../queries'
import {
  PROGRAM_SETUP_FIELDS,
  type OnboardingStepProps,
  type OnboardingSummaryProps,
  type ProgramSetupField,
} from '../types'
import { useTermWizard, useWizardDraft } from '../wizard/useTermWizard'
import type { WizardDraft } from '../wizard/draft'
import { CREATING, FIRST_PROGRAM_KEY, firstRunOf, useProgress } from './progress'
import { StepFrame, SummaryIcon, SummaryRow } from './StepFrame'

const NAME_MAX = ProfileUpdateInputBodySchema.properties.display_name.anyOf[0].maxLength

const RESTORE = { level: 'account', group: 'data', section: 'restore' } as const

/**
 * Language and appearance, the same controls as in settings; both apply at once. An account made
 * without signing up is asked for its name here, as signing up asks everyone else.
 */
export function WelcomeStep({ programId, nav }: OnboardingStepProps) {
  const [firstProgram, setFirstProgram] = useUiPref<string | null>(FIRST_PROGRAM_KEY, null)
  const [progress, setProgress] = useProgress()
  const settings = useSettingsDialog()
  const { locale, changeLocale } = useLocale()
  const updatePreferences = useUpdatePreferences()
  const { theme } = useTheme()
  const setTheme = useSetTheme()
  const { user } = useAuth()
  const queryClient = useQueryClient()
  const nameId = useId()
  const [nameMissing, setNameMissing] = useState(false)
  const rename = useMutation({
    ...accountProfileUpdateMutation(),
    onSuccess: (data) => {
      queryClient.setQueryData(accountProfileGetQueryKey(), data)
      nav.next()
    },
    onError: toastError,
  })
  const asksName = user?.signs_in === false
  const name = progress.name ?? user?.display_name ?? ''

  const submit = (event: SubmitEvent) => {
    event.preventDefault()
    const display_name = name.trim()
    if (!asksName || (display_name && display_name === user.display_name)) return nav.next()
    setNameMissing(!display_name)
    if (display_name) rename.mutate({ body: { display_name } })
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-1 flex-col gap-8">
      <StepFrame
        nav={nav}
        action={
          <Button type="submit" disabled={rename.isPending}>
            {rename.isPending ? m.common_saving() : m.academics_onboarding_continue()}
          </Button>
        }
      >
        <SettingsGroup>
          {asksName ? (
            <SettingRow
              label={m.auth_display_name_label()}
              htmlFor={nameId}
              note={
                nameMissing && !name.trim() ? (
                  <FieldError id={`${nameId}-error`}>{m.auth_display_name_required()}</FieldError>
                ) : null
              }
            >
              <Input
                id={nameId}
                className="w-56"
                value={name}
                maxLength={NAME_MAX}
                readOnly={rename.isPending}
                autoComplete="nickname"
                aria-invalid={nameMissing && !name.trim() ? true : undefined}
                aria-describedby={nameMissing && !name.trim() ? `${nameId}-error` : undefined}
                onChange={(event) => setProgress({ name: event.target.value })}
              />
            </SettingRow>
          ) : null}
          <SettingRow label={m.settings_language_label()}>
            {(labelId) => (
              <ChoiceControl<AppLocale>
                labelId={labelId}
                value={locale}
                onChange={(next) => {
                  changeLocale(next)
                  updatePreferences({ locale: next })
                }}
                options={[
                  { value: 'en', label: 'English' },
                  { value: 'zh-CN', label: '简体中文' },
                ]}
              />
            )}
          </SettingRow>
          <SettingRow label={m.settings_theme_label()}>
            {(labelId) => (
              <ChoiceControl
                labelId={labelId}
                value={theme}
                onChange={setTheme}
                options={THEME_OPTIONS.map((option) => ({
                  value: option.value,
                  label: option.label(),
                }))}
              />
            )}
          </SettingRow>
        </SettingsGroup>
        {/* An account that had Semestra before: its backup brings the Program, and ends onboarding.
            With a Program made here there is one to finish, so it is no longer offered. */}
        {programId ? null : (
          <Button
            type="button"
            variant="link"
            className="self-center text-muted-foreground"
            onPointerEnter={() => settings.prepare(RESTORE)}
            onFocus={() => settings.prepare(RESTORE)}
            onClick={() => {
              // No Program came of an attempt to create one: the next is the backup's.
              if (firstProgram === CREATING) setFirstProgram(null)
              settings.open(RESTORE)
            }}
          >
            {m.academics_onboarding_restore()}
          </Button>
        )}
      </StepFrame>
    </form>
  )
}

/**
 * The Program: created on the first "Continue"; coming back to the step edits the same one, and
 * setup rows that changed are applied to it. The form keeps what was typed, saved or not.
 */
export function ProgramStep({ programId, nav }: OnboardingStepProps) {
  const queryClient = useQueryClient()
  const router = useRouter()
  const [progress, setProgress] = useProgress()
  const [, setFirstProgram] = useUiPref<string | null>(FIRST_PROGRAM_KEY, null)
  const programs = useQuery(academicsProgramListOptions()).data?.items
  const program = programs?.find((p) => p.id === programId)
  const setupFields = useExtensions<ProgramSetupField>(PROGRAM_SETUP_FIELDS)
  const create = useMutation(academicsProgramCreateMutation())
  const update = useMutation(academicsProgramUpdateMutation())

  /** Whether onboarding goes on: not when the account was set up somewhere else meanwhile. */
  const save = useMutation({
    mutationFn: async ({ setup, ...fields }: ProgramFormValues): Promise<boolean> => {
      const values = setup ?? {}
      let id = programId
      if (!id) {
        // The first run may have its Program already: another tab came past this step, or the
        // answer to creating it was lost. It is the first one then, not a second.
        const listed = (await serverQueryData(queryClient, academicsProgramListOptions())).items
        if (listed.length > 0) await refetchUiPrefs(queryClient, [FIRST_PROGRAM_KEY])
        const firstRun = firstRunOf(
          listed,
          cachedUiPref<string | null>(queryClient, FIRST_PROGRAM_KEY),
        )
        if (firstRun.state === 'finished') return false
        id = firstRun.program?.id ?? ''
      }
      if (!id) {
        // Said, and saved, before there is a Program: one without it would count as finished.
        await saveUiPref(queryClient, FIRST_PROGRAM_KEY, CREATING)
        const created = await create.mutateAsync({ body: { ...fields, setup: values } })
        putProgram(queryClient, created)
        setFirstProgram(created.id)
        // At once rather than after the usual delay: other tabs go by it.
        void flushUiPrefs(queryClient)
      } else {
        const programId = id
        const saved = await update.mutateAsync({ path: { program_id: programId }, body: fields })
        putProgram(queryClient, saved)
        const changed = setupFields.filter((f) => values[f.id] !== progress.appliedSetup?.[f.id])
        await Promise.all(changed.map((f) => f.apply(programId, values[f.id], queryClient)))
      }
      setProgress({ appliedSetup: values })
      return true
    },
    onError: toastError,
    onSuccess: (goesOn) => {
      invalidateAcademics(queryClient)
      if (goesOn) nav.next()
      else router.history.replace('/')
    },
  })

  // What is shown before anything is typed; the time zone is detected once.
  const [initial] = useState(() =>
    program ? programDraftOf(program, progress.appliedSetup) : emptyProgram(),
  )
  return (
    <ProgramForm
      value={progress.program ?? initial}
      onChange={(draft) => setProgress({ program: draft })}
      onSubmit={(body) => {
        if (!save.isPending) save.mutate(body)
      }}
      footer={
        <StepFrame
          nav={nav}
          action={
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? m.common_saving() : m.academics_onboarding_continue()}
            </Button>
          }
        />
      }
    />
  )
}

/**
 * The first term: the term wizard's two pages, offering only the import sources whose setup is
 * done. Once created, coming back shows it instead of making another.
 */
export function TermStep(props: OnboardingStepProps) {
  const terms = useTerms(props.programId)
  const draft = useWizardDraft(props.programId)
  // Settled when the step opens, so that creating the term does not redraw the step as it leaves.
  const [existing, setExisting] = useState<Term[] | null>(null)
  if (!existing && terms.data) setExisting(terms.data.items)
  if (!existing || !draft) return <StepFrame nav={props.nav} reads={[terms]} />
  if (existing.length === 0) return <NewTerm {...props} initial={draft} />
  return (
    <StepFrame nav={props.nav} done>
      <SettingsGroup>
        {existing.map((term) => (
          <SettingRow
            key={term.id}
            label={term.name}
            description={m.academics_course_count({ count: term.course_count })}
          >
            <span className="text-sm text-muted-foreground">
              {day(term.start_date)} – {day(term.end_date)}
            </span>
          </SettingRow>
        ))}
      </SettingsGroup>
    </StepFrame>
  )
}

function NewTerm({
  programId,
  nav,
  provides,
  initial,
}: OnboardingStepProps & { initial: WizardDraft }) {
  const wizard = useTermWizard({
    programId,
    provides,
    initial,
    onCreated: nav.next,
    coursesHeading: (
      <h2
        tabIndex={-1}
        ref={focusOnMount}
        className="font-heading text-lg font-medium outline-none"
      >
        {m.academics_wizard_courses_title()}
      </h2>
    ),
  })
  if (wizard.page === 'term')
    return (
      <StepFrame
        nav={nav}
        action={<Button onClick={wizard.next}>{m.academics_onboarding_continue()}</Button>}
      >
        {wizard.fields}
      </StepFrame>
    )
  return (
    <>
      <StepFrame
        // The courses are part of the term: leaving it for later is on its first page.
        nav={{ ...nav, skip: undefined }}
        onBack={wizard.back}
        wide
        action={
          <>
            <span className="truncate text-sm text-muted-foreground max-sm:hidden">
              {wizard.summary}
            </span>
            <Button onClick={wizard.submit} disabled={wizard.busy}>
              {wizard.saving ? m.common_saving() : m.academics_wizard_create()}
            </Button>
          </>
        }
      >
        {wizard.fields}
      </StepFrame>
      {wizard.confirm}
    </>
  )
}

const day = (iso: string) => formatDate(`${iso}T00:00`)

/** The Program and the first term on the done step; the steps between add their own rows. */
export function ProgramSummary({ programId, onOpen }: OnboardingSummaryProps) {
  const program = usePrograms().data?.items.find((p) => p.id === programId)
  const setupFields = useExtensions<ProgramSetupField>(PROGRAM_SETUP_FIELDS)
  return (
    <SummaryRow
      media={<SummaryIcon icon={GraduationCap} />}
      title={m.academics_onboarding_program_title()}
      detail={
        <>
          {[program?.name, program?.institution].filter(Boolean).join(' · ')}
          {setupFields.map(({ id, Summary }) =>
            Summary ? <Summary key={id} programId={programId} /> : null,
          )}
        </>
      }
      done
      onOpen={onOpen}
    />
  )
}

export function TermSummary({ programId, onOpen }: OnboardingSummaryProps) {
  const term = useTerms(programId).data?.items[0]
  return (
    <SummaryRow
      media={<SummaryIcon icon={CalendarRange} />}
      title={m.academics_onboarding_term_title()}
      detail={
        term
          ? `${term.name} · ${m.academics_course_count({ count: term.course_count })}`
          : undefined
      }
      done={term !== undefined}
      onOpen={onOpen}
    />
  )
}
