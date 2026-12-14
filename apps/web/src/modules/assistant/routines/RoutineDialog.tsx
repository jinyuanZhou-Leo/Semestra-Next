import type { EventTrigger, PresetOut, RoutineOut, Schedule } from '@semestra/api-client'
import {
  agentRoutineCreateMutation,
  agentRoutineListOptions,
  agentRoutineUpdateMutation,
  agentSkillListOptions,
} from '@semestra/api-client/react-query'
import { RoutineCreateInputBodySchema } from '@semestra/api-client/schemas'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Clock2 } from 'lucide-react'
import { type FormEvent, useId, useRef, useState } from 'react'
import { toApiError } from '@/app/api'
import { ChoiceControl } from '@/app/settings/choice'
import { SettingRow, SettingsGroup } from '@/app/settings/rows'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { DateField } from '@/components/DateField'
import { WeekdayPicker } from '@/components/WeekdayPicker'
import type { DialogTargetProps } from '@/lib/dialog-target'
import { toastError } from '@/lib/errors'
import { TIME_INPUT } from '@/lib/time-input'
import { useProgram } from '@/modules/academics/queries'
import { todayIn } from '@/modules/schedule/time'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/ui/dialog'
import { FieldError } from '@/ui/field'
import { Input } from '@/ui/input'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/ui/input-group'
import { Item, ItemContent, ItemTitle } from '@/ui/item'
import { Label } from '@/ui/label'
import { ScrollArea } from '@/ui/scroll-area'
import { PromptEditor, type PromptEditorHandle } from '../components/PromptEditor'
import { EMPTY_PROMPT, type PromptValue, promptDoc } from '../prompt'
import { PERMISSIONS, type Permission, permissionHint, permissionLabel } from './permission'
import { routineSaved } from './queries'
import { CoursePicker } from './CoursePicker'
import { codeOf, isoOf } from './schedule'
import {
  EVENT_KINDS,
  type EventKind,
  type Lead,
  LEADS,
  eventHint,
  eventLabel,
  leadLabel,
} from './trigger'

const TITLE_MAX = RoutineCreateInputBodySchema.properties.title.anyOf[0].maxLength
const PROMPT_MAX = RoutineCreateInputBodySchema.properties.prompt.maxLength

type Kind = Schedule['kind']

const DAYS = Array.from({ length: 31 }, (_, i) => String(i + 1))

/** What the form holds: every kind's fields, so switching back and forth keeps them. */
type Draft = {
  title: string
  trigger: 'time' | 'event'
  kind: Kind
  time: string
  date: string
  weekdays: number[]
  day: string
  event: EventKind
  courseIds: string[] | null
  inbox: boolean
  lead: Lead
  permission: Permission
}

/** What a new or saved routine starts the form with: its own, or a preset's. */
type Source = Pick<RoutineOut, 'title' | 'schedule' | 'event' | 'permission'>

function draftOf(source: Source | null, today: string): Draft {
  const s = source?.schedule
  const e = source?.event
  return {
    title: source?.title ?? '',
    trigger: e ? 'event' : 'time',
    kind: s?.kind ?? 'daily',
    time: s?.time ?? '08:00',
    date: s?.date ?? today,
    weekdays: s?.weekdays?.length ? s.weekdays.map(isoOf) : [1, 2, 3, 4, 5],
    day: String(s?.day ?? 1),
    event: e?.kind ?? 'announcement',
    courseIds: e?.course_ids ?? null,
    inbox: e?.inbox ?? false,
    lead: e?.lead ?? '1d',
    permission: source?.permission ?? 'draft',
  }
}

function eventOf(draft: Draft): EventTrigger {
  const due = draft.event === 'due_soon'
  return {
    kind: draft.event,
    course_ids: draft.courseIds,
    inbox: due && draft.courseIds !== null && draft.inbox,
    lead: due ? draft.lead : null,
  }
}

function scheduleOf(draft: Draft): Schedule {
  return {
    kind: draft.kind,
    time: draft.time,
    date: draft.kind === 'once' ? draft.date : null,
    weekdays: draft.kind === 'weekly' ? draft.weekdays.toSorted().map(codeOf) : [],
    day: draft.kind === 'monthly' ? Number(draft.day) : null,
  }
}

/**
 * Creates or edits a routine (M12 自动任务): its name, the prompt (with `/` skills and `@`
 * references, as in the chat), and when it runs: at set times, or when something happens in its
 * courses. Spread `useDialogTarget().props`; `routine` is null for a new one, which `preset`
 * fills in (the form is still the user's to change before it is created).
 */
export function RoutineDialog({
  programId,
  routine,
  preset = null,
  onSaved,
  open,
  onOpenChange,
  onOpenChangeComplete,
}: {
  programId: string
  routine: RoutineOut | null
  preset?: PresetOut | null
  onSaved?: (routine: RoutineOut) => void
} & DialogTargetProps) {
  // Kept while it closes, so the form does not collapse during the closing animation.
  const [shown, setShown] = useState(false)
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={(isOpen) => {
        setShown(isOpen)
        onOpenChangeComplete(isOpen)
      }}
    >
      {/* Anchored at the top, so the form grows downwards (the title stays) as rows come and go. */}
      <DialogContent data-anchor="top" className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{routine ? m.routines_edit_title() : m.routines_new_title()}</DialogTitle>
        </DialogHeader>
        {/* A new form each time it opens, so it starts from what is saved. */}
        {open || shown ? (
          <RoutineForm
            key={routine?.id ?? preset?.id ?? 'new'}
            programId={programId}
            routine={routine}
            preset={routine ? null : preset}
            onDone={(saved) => {
              onOpenChange(false)
              onSaved?.(saved)
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

function RoutineForm({
  programId,
  routine,
  preset,
  onDone,
}: {
  programId: string
  routine: RoutineOut | null
  preset: PresetOut | null
  onDone: (routine: RoutineOut) => void
}) {
  const fid = useId()
  const queryClient = useQueryClient()
  const timezone = useProgram(programId).data?.timezone
  const [draft, setDraft] = useState(() =>
    draftOf(
      routine ?? preset,
      timezone ? todayIn(timezone) : new Date().toISOString().slice(0, 10),
    ),
  )
  const start = routine ?? preset
  const [prompt, setPrompt] = useState<PromptValue>(
    start ? { text: start.prompt, compact: false, references: start.references } : EMPTY_PROMPT,
  )
  const [touched, setTouched] = useState(false)
  const [timePassed, setTimePassed] = useState(false)
  // Full access waits for a confirmation before the form takes it.
  const [confirmAll, setConfirmAll] = useState(false)
  const editor = useRef<PromptEditorHandle>(null)
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setTimePassed(false)
    setDraft((d) => ({ ...d, [key]: value }))
  }

  const onError = (error: unknown) => {
    const api = toApiError(error)
    const errors = (api.params.errors ?? []) as { code?: string }[]
    if (errors.some((e) => e.code === 'routine_time_passed')) setTimePassed(true)
    else toastError(error)
  }
  const onSuccess = (saved: RoutineOut) => {
    routineSaved(queryClient, saved)
    onDone(saved)
  }
  const create = useMutation({ ...agentRoutineCreateMutation(), onSuccess, onError })
  const update = useMutation({ ...agentRoutineUpdateMutation(), onSuccess, onError })
  const pending = create.isPending || update.isPending
  // At the account's limit the server makes a new routine turned off; the form says so.
  const listed = useQuery(agentRoutineListOptions({ query: { program_id: programId } })).data
  const createOff = !routine && !!listed && listed.enabled_count >= listed.enabled_limit

  // A new routine without a name takes the start of its prompt; a saved one keeps a name.
  const titleMissing = !!routine && !draft.title.trim()
  const promptMissing = !prompt.text.trim()
  const promptTooLong = prompt.text.trim().length > PROMPT_MAX
  // A skill picked earlier that is no longer there: a run would fail on it.
  const skills = useQuery({ ...agentSkillListOptions(), staleTime: 5 * 60_000 }).data?.items
  const goneSkills = skills
    ? prompt.references.filter((r) => r.kind === 'skill' && !skills.some((s) => s.name === r.id))
    : []

  function submit(event?: FormEvent) {
    event?.preventDefault()
    setTouched(true)
    // Read from the editor: Enter right after a keystroke can come before `prompt` re-renders.
    const value = editor.current?.read() ?? prompt
    const text = value.text.trim()
    if (titleMissing || !text || text.length > PROMPT_MAX || goneSkills.length > 0 || pending) {
      return
    }
    const trigger =
      draft.trigger === 'event'
        ? { schedule: null, event: eventOf(draft) }
        : { schedule: scheduleOf(draft), event: null }
    const body = {
      title: draft.title.trim() || undefined,
      prompt: text,
      references: value.references,
      permission: draft.permission,
      ...trigger,
    }
    if (routine) update.mutate({ path: { id: routine.id }, body })
    else create.mutate({ body: { program_id: programId, preset: preset?.id ?? null, ...body } })
  }

  const kinds = [
    { value: 'once', label: m.routines_repeat_once() },
    { value: 'daily', label: m.routines_repeat_daily() },
    { value: 'weekly', label: m.routines_repeat_weekly() },
    { value: 'monthly', label: m.routines_repeat_monthly() },
  ] as const

  return (
    <form noValidate onSubmit={submit} className="flex flex-col gap-6">
      <ScrollArea>
        <div className="flex flex-col gap-6">
          <SettingsGroup>
            <SettingRow
              label={m.routines_name()}
              htmlFor={`${fid}-title`}
              note={touched && titleMissing ? <FieldError>{m.common_required()}</FieldError> : null}
            >
              <Input
                id={`${fid}-title`}
                className="w-64"
                maxLength={TITLE_MAX}
                aria-invalid={(touched && titleMissing) || undefined}
                placeholder={routine ? undefined : m.routines_name_placeholder()}
                value={draft.title}
                onChange={(e) => set('title', e.target.value)}
              />
            </SettingRow>
            <Item className="flex-col items-stretch gap-2">
              <ItemContent>
                <ItemTitle>
                  <Label id={`${fid}-prompt`}>{m.routines_prompt()}</Label>
                </ItemTitle>
              </ItemContent>
              <PromptEditor
                ref={editor}
                label={m.routines_prompt()}
                placeholder={m.routines_prompt_placeholder()}
                programId={programId}
                slash
                tall
                menuSide="bottom"
                initialContent={start ? promptDoc(start.prompt, start.references) : null}
                className="w-full rounded-xl border transition-shadow focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50"
                onChange={(value) => setPrompt(value)}
              />
              {touched && promptMissing ? <FieldError>{m.common_required()}</FieldError> : null}
              {promptTooLong ? (
                <FieldError>{m.routines_prompt_too_long({ max: PROMPT_MAX })}</FieldError>
              ) : null}
              {goneSkills.length > 0 ? (
                <FieldError>
                  {m.routines_skill_unavailable({
                    skills: goneSkills.map((r) => `/${r.label}`).join(m.routines_list_separator()),
                  })}
                </FieldError>
              ) : null}
            </Item>
          </SettingsGroup>
          <SettingsGroup>
            <SettingRow label={m.routines_trigger()}>
              {(labelId) => (
                <ChoiceControl
                  labelId={labelId}
                  value={draft.trigger}
                  onChange={(trigger) => set('trigger', trigger)}
                  options={[
                    { value: 'time', label: m.routines_trigger_time() },
                    { value: 'event', label: m.routines_trigger_event() },
                  ]}
                />
              )}
            </SettingRow>
            {draft.trigger === 'event'
              ? [
                  <SettingRow key="event" label={m.routines_event()}>
                    {(labelId) => (
                      <ChoiceControl
                        select
                        labelId={labelId}
                        selectClassName="w-44"
                        value={draft.event}
                        onChange={(event) => set('event', event)}
                        options={EVENT_KINDS.map((kind) => ({
                          value: kind,
                          label: eventLabel(kind),
                          hint: eventHint(kind),
                        }))}
                      />
                    )}
                  </SettingRow>,
                  draft.event === 'due_soon' ? (
                    <SettingRow key="lead" label={m.routines_lead()}>
                      {(labelId) => (
                        <ChoiceControl
                          select
                          labelId={labelId}
                          selectClassName="w-44"
                          value={draft.lead}
                          onChange={(lead) => set('lead', lead)}
                          options={LEADS.map((lead) => ({ value: lead, label: leadLabel(lead) }))}
                        />
                      )}
                    </SettingRow>
                  ) : null,
                  <SettingRow key="courses" label={m.routines_courses()}>
                    {(labelId) => (
                      <CoursePicker
                        programId={programId}
                        labelId={labelId}
                        withInbox={draft.event === 'due_soon'}
                        value={{ courseIds: draft.courseIds, inbox: draft.inbox }}
                        onChange={({ courseIds, inbox }) =>
                          setDraft((d) => ({ ...d, courseIds, inbox }))
                        }
                      />
                    )}
                  </SettingRow>,
                ]
              : [
                  <SettingRow key="repeat" label={m.routines_repeat()}>
                    {(labelId) => (
                      <ChoiceControl
                        labelId={labelId}
                        value={draft.kind}
                        onChange={(kind) => set('kind', kind)}
                        options={kinds}
                      />
                    )}
                  </SettingRow>,
                  draft.kind === 'once' ? (
                    <SettingRow
                      key="date"
                      label={m.routines_date()}
                      htmlFor={`${fid}-date`}
                      note={timePassed ? <FieldError>{m.routines_time_passed()}</FieldError> : null}
                    >
                      <DateField
                        id={`${fid}-date`}
                        className="w-44"
                        value={draft.date}
                        placeholder={m.routines_date()}
                        invalid={timePassed}
                        onChange={(day) => set('date', day)}
                      />
                    </SettingRow>
                  ) : draft.kind === 'weekly' ? (
                    <SettingRow key="weekdays" label={m.routines_weekdays()}>
                      {(labelId) => (
                        <WeekdayPicker
                          multiple
                          aria-labelledby={labelId}
                          value={draft.weekdays}
                          onValueChange={(days) => set('weekdays', days)}
                        />
                      )}
                    </SettingRow>
                  ) : draft.kind === 'monthly' ? (
                    <SettingRow key="day" label={m.routines_day()}>
                      {(labelId) => (
                        <ChoiceControl
                          select
                          labelId={labelId}
                          selectClassName="w-32"
                          value={draft.day}
                          onChange={(day) => set('day', day)}
                          options={DAYS.map((day) => ({
                            value: day,
                            label: m.routines_day_option({ day }),
                          }))}
                        />
                      )}
                    </SettingRow>
                  ) : null,
                  <SettingRow key="time" label={m.routines_time()} htmlFor={`${fid}-time`}>
                    <InputGroup className="w-32">
                      <InputGroupInput
                        id={`${fid}-time`}
                        type="time"
                        className={TIME_INPUT}
                        value={draft.time}
                        onChange={(e) => e.target.value && set('time', e.target.value)}
                      />
                      <InputGroupAddon>
                        <Clock2 aria-hidden />
                      </InputGroupAddon>
                    </InputGroup>
                  </SettingRow>,
                ]}
          </SettingsGroup>
          <SettingsGroup>
            <SettingRow
              label={m.routines_permission()}
              // The list says what each means; only full access is worth saying again.
              description={
                draft.permission === 'all' ? (
                  <span className="text-destructive">{permissionHint('all')}</span>
                ) : undefined
              }
            >
              {(labelId) => (
                <ChoiceControl
                  select
                  labelId={labelId}
                  selectClassName="w-44"
                  value={draft.permission}
                  onChange={(permission) =>
                    permission === 'all' ? setConfirmAll(true) : set('permission', permission)
                  }
                  options={PERMISSIONS.map((permission) => ({
                    value: permission,
                    label: permissionLabel(permission),
                    hint: permissionHint(permission),
                    destructive: permission === 'all',
                  }))}
                />
              )}
            </SettingRow>
          </SettingsGroup>
        </div>
      </ScrollArea>
      <ConfirmDialog
        open={confirmAll}
        onOpenChange={setConfirmAll}
        title={m.routines_permission_all_confirm_title()}
        description={m.routines_permission_all_confirm_description()}
        confirmLabel={m.routines_permission_all_confirm()}
        onConfirm={() => {
          set('permission', 'all')
          setConfirmAll(false)
        }}
      />
      <p className="-mt-2 text-xs text-muted-foreground">
        {createOff && listed ? (
          <span className="block">
            {m.routines_create_off_note({ limit: listed.enabled_limit })}
          </span>
        ) : null}
        <span className="block">
          {draft.trigger === 'event' ? m.routines_rules_event() : m.routines_rules_time()}
        </span>
      </p>
      <DialogFooter>
        <DialogClose render={<Button type="button" variant="outline" disabled={pending} />}>
          {m.common_cancel()}
        </DialogClose>
        <Button type="submit" disabled={pending}>
          {pending ? m.common_saving() : routine ? m.common_save() : m.routines_create()}
        </Button>
      </DialogFooter>
    </form>
  )
}
