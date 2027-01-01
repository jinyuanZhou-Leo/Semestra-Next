import { scheduleExceptionUpsertMutation } from '@semestra/api-client/react-query'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Clock2 } from 'lucide-react'
import { type FormEvent, useId, useState } from 'react'
import { DateField } from '@/components/DateField'
import { toastError } from '@/lib/errors'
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
import { Field, FieldError, FieldLabel } from '@/ui/field'
import { Input } from '@/ui/input'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/ui/input-group'
import { TIME_INPUT } from '@/lib/time-input'
import { Textarea } from '@/ui/textarea'
import { refreshedSchedule } from '../queries'

export type MoveTarget = {
  meetingId: string
  originalDate: string
  /** Current values (wall-clock, Program time zone). */
  date: string
  start: string
  end: string
  location: string
  note: string
}

/** Move one class to another day, time or room, as an exception of its meeting (M04 §2). */
export function MoveDialog({
  target,
  open,
  onOpenChangeComplete,
  onOpenChange,
}: {
  target: MoveTarget
  open: boolean
  /** Clear what the dialog is about here, once it has closed (`useDialogTarget`). */
  onOpenChangeComplete?: (open: boolean) => void
  onOpenChange: (open: boolean) => void
}) {
  const fid = useId()
  const queryClient = useQueryClient()
  const [date, setDate] = useState(target.date)
  const [start, setStart] = useState(target.start)
  const [end, setEnd] = useState(target.end)
  const [location, setLocation] = useState(target.location)
  const [note, setNote] = useState(target.note)
  const [touched, setTouched] = useState(false)
  const save = useMutation({
    ...scheduleExceptionUpsertMutation(),
    onError: toastError,
    // Closes once the section and the calendars show the change (1 s at most).
    onSuccess: async () => {
      await refreshedSchedule(queryClient)
      onOpenChange(false)
    },
  })
  const endInvalid = !end || (start !== '' && start >= end)

  const submit = (event: FormEvent) => {
    event.preventDefault()
    setTouched(true)
    if (!date || !start || endInvalid) return
    save.mutate({
      path: { meeting_id: target.meetingId, original_date: target.originalDate },
      body: {
        kind: 'moved',
        new_date: date,
        new_start_time: start,
        new_end_time: end,
        // An empty string clears the room for this class; null would keep the meeting's.
        new_location: location.trim(),
        note: note.trim() || null,
      },
    })
  }

  return (
    <Dialog
      open={open}
      onOpenChangeComplete={onOpenChangeComplete}
      onOpenChange={(next) => !save.isPending && onOpenChange(next)}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{m.schedule_move_title()}</DialogTitle>
        </DialogHeader>
        <form
          noValidate
          onSubmit={submit}
          className="grid grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1fr)] gap-4"
        >
          <Field data-invalid={(touched && !date) || undefined}>
            <FieldLabel htmlFor={`${fid}-1`}>{m.schedule_date()}</FieldLabel>
            <DateField
              id={`${fid}-1`}
              value={date}
              onChange={setDate}
              placeholder={m.schedule_date_placeholder()}
            />
            {touched && !date ? <FieldError>{m.schedule_required()}</FieldError> : null}
          </Field>
          <Field data-invalid={(touched && !start) || undefined}>
            <FieldLabel htmlFor={`${fid}-2`}>{m.schedule_start_time()}</FieldLabel>
            <InputGroup>
              <InputGroupInput
                id={`${fid}-2`}
                aria-invalid={(touched && !start) || undefined}
                type="time"
                className={TIME_INPUT}
                value={start}
                onChange={(e) => setStart(e.target.value)}
              />
              <InputGroupAddon>
                <Clock2 aria-hidden />
              </InputGroupAddon>
            </InputGroup>
            {touched && !start ? <FieldError>{m.schedule_required()}</FieldError> : null}
          </Field>
          <Field data-invalid={(touched && endInvalid) || undefined}>
            <FieldLabel htmlFor={`${fid}-3`}>{m.schedule_end_time()}</FieldLabel>
            <InputGroup>
              <InputGroupInput
                id={`${fid}-3`}
                aria-invalid={(touched && endInvalid) || undefined}
                type="time"
                className={TIME_INPUT}
                value={end}
                onChange={(e) => setEnd(e.target.value)}
              />
              <InputGroupAddon>
                <Clock2 aria-hidden />
              </InputGroupAddon>
            </InputGroup>
            {touched && endInvalid ? (
              <FieldError>
                {end ? m.error_schedule_time_range_invalid() : m.schedule_required()}
              </FieldError>
            ) : null}
          </Field>
          <Field className="col-span-3">
            <FieldLabel htmlFor={`${fid}-4`}>{m.schedule_location()}</FieldLabel>
            <Input id={`${fid}-4`} value={location} onChange={(e) => setLocation(e.target.value)} />
          </Field>
          <Field className="col-span-3">
            <FieldLabel htmlFor={`${fid}-5`}>{m.schedule_note()}</FieldLabel>
            <Textarea
              id={`${fid}-5`}
              rows={2}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
          <DialogFooter className="col-span-3">
            <DialogClose
              render={<Button type="button" variant="outline" disabled={save.isPending} />}
            >
              {m.common_cancel()}
            </DialogClose>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? m.common_saving() : m.common_save()}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
