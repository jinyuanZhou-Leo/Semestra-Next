import type { RoutineOut, Schedule } from '@semestra/api-client'
import {
  agentRoutineCreateMutation,
  agentRoutineUpdateMutation,
} from '@semestra/api-client/react-query'
import { RoutineCreateInputBodySchema } from '@semestra/api-client/schemas'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Clock2 } from 'lucide-react'
import { type FormEvent, useId, useRef, useState } from 'react'
import { toApiError } from '@/app/api'
import { ChoiceControl } from '@/app/settings/choice'
import { SettingRow, SettingsGroup } from '@/app/settings/rows'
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
import { PromptEditor, type PromptEditorHandle } from '../components/PromptEditor'
import { EMPTY_PROMPT, type PromptValue, promptDoc } from '../prompt'
import { routineSaved } from './queries'
import { codeOf, isoOf } from './schedule'

const TITLE_MAX = RoutineCreateInputBodySchema.properties.title.maxLength

type Kind = Schedule['kind']

const DAYS = Array.from({ length: 31 }, (_, i) => String(i + 1))

/** What the form holds: every kind's fields, so switching back and forth keeps them. */
type Draft = {
  title: string
  kind: Kind
  time: string
  date: string
  weekdays: number[]
  day: string
}

function draftOf(routine: RoutineOut | null, today: string): Draft {
  const s = routine?.schedule
  return {
    title: routine?.title ?? '',
    kind: s?.kind ?? 'daily',
    time: s?.time ?? '08:00',
    date: s?.date ?? today,
    weekdays: s?.weekdays?.length ? s.weekdays.map(isoOf) : [1, 2, 3, 4, 5],
    day: String(s?.day ?? 1),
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
 * Creates or edits a routine (M12 定时任务): its name, the prompt (with `/` skills and `@`
 * references, as in the chat), how often and at what time. Spread `useDialogTarget().props`;
 * `routine` is null for a new one.
 */
export function RoutineDialog({
  programId,
  routine,
  onSaved,
  open,
  onOpenChange,
  onOpenChangeComplete,
}: {
  programId: string
  routine: RoutineOut | null
  onSaved?: (routine: RoutineOut) => void
} & DialogTargetProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} onOpenChangeComplete={onOpenChangeComplete}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{routine ? m.routines_edit_title() : m.routines_new_title()}</DialogTitle>
        </DialogHeader>
        {/* A new form each time it opens, so it starts from what is saved. */}
        {open ? (
          <RoutineForm
            key={routine?.id ?? 'new'}
            programId={programId}
            routine={routine}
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
  onDone,
}: {
  programId: string
  routine: RoutineOut | null
  onDone: (routine: RoutineOut) => void
}) {
  const fid = useId()
  const queryClient = useQueryClient()
  const timezone = useProgram(programId).data?.timezone
  const [draft, setDraft] = useState(() =>
    draftOf(routine, timezone ? todayIn(timezone) : new Date().toISOString().slice(0, 10)),
  )
  const [prompt, setPrompt] = useState<PromptValue>(
    routine
      ? { text: routine.prompt, compact: false, references: routine.references }
      : EMPTY_PROMPT,
  )
  const [touched, setTouched] = useState(false)
  const [timePassed, setTimePassed] = useState(false)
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

  const titleMissing = !draft.title.trim()
  const promptMissing = !prompt.text.trim()

  function submit(event?: FormEvent) {
    event?.preventDefault()
    setTouched(true)
    // Read from the editor: Enter right after a keystroke can come before `prompt` re-renders.
    const value = editor.current?.read() ?? prompt
    if (titleMissing || !value.text.trim() || pending) return
    const body = {
      title: draft.title.trim(),
      prompt: value.text.trim(),
      references: value.references,
      schedule: scheduleOf(draft),
    }
    if (routine) update.mutate({ path: { id: routine.id }, body })
    else create.mutate({ body: { program_id: programId, ...body } })
  }

  const kinds = [
    { value: 'once', label: m.routines_repeat_once() },
    { value: 'daily', label: m.routines_repeat_daily() },
    { value: 'weekly', label: m.routines_repeat_weekly() },
    { value: 'monthly', label: m.routines_repeat_monthly() },
  ] as const

  return (
    <form noValidate onSubmit={submit} className="flex flex-col gap-6">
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
            placeholder={m.routines_name_placeholder()}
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
            menuSide="bottom"
            initialContent={routine ? promptDoc(routine.prompt, routine.references) : null}
            className="w-full rounded-xl border transition-shadow focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50"
            onChange={(value) => setPrompt(value)}
            onEnter={() => submit()}
          />
          {touched && promptMissing ? <FieldError>{m.common_required()}</FieldError> : null}
        </Item>
      </SettingsGroup>
      <SettingsGroup>
        <SettingRow label={m.routines_repeat()}>
          {(labelId) => (
            <ChoiceControl
              labelId={labelId}
              value={draft.kind}
              onChange={(kind) => set('kind', kind)}
              options={kinds}
            />
          )}
        </SettingRow>
        {draft.kind === 'once' ? (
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
                options={DAYS.map((day) => ({ value: day, label: m.routines_day_option({ day }) }))}
              />
            )}
          </SettingRow>
        ) : null}
        <SettingRow label={m.routines_time()} htmlFor={`${fid}-time`}>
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
        </SettingRow>
      </SettingsGroup>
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
