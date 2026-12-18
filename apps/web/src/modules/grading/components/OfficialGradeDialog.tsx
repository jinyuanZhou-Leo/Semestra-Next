import type { CourseResult } from '@semestra/api-client'
import { gradingCourseResultUpdateMutation } from '@semestra/api-client/react-query'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { type FormEvent, useId, useState } from 'react'
import { toastError } from '@/lib/errors'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/ui/dialog'
import { Field, FieldError, FieldGroup, FieldLabel } from '@/ui/field'
import { Input } from '@/ui/input'
import { ToggleGroup, ToggleGroupItem } from '@/ui/toggle-group'
import { SEGMENT, SEGMENTED } from '@/lib/segmented'
import { cn } from '@/lib/utils'
import { invalidateGrading, putInGradebook } from '../queries'
import { parseDecimal } from '../score'

/** The official final grade, which replaces the computed one (M03 §5.1). */
export function OfficialGradeDialog({
  result,
  open,
  onOpenChange,
  onOpenChangeComplete,
}: {
  result: CourseResult
  open: boolean
  onOpenChange: (open: boolean) => void
  onOpenChangeComplete?: (open: boolean) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} onOpenChangeComplete={onOpenChangeComplete}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>
            {result.basis === 'pass_fail'
              ? m.grading_official_result()
              : m.grading_official_grade()}
          </DialogTitle>
          <DialogDescription>
            {result.basis === 'pass_fail'
              ? m.grading_official_result_hint()
              : m.grading_official_hint()}
          </DialogDescription>
        </DialogHeader>
        {result.basis === 'pass_fail' ? (
          <OfficialResultForm
            key={`${result.pass_fail_result ?? ''}-${String(open)}`}
            result={result}
            onDone={() => onOpenChange(false)}
          />
        ) : (
          <OfficialGradeForm
            key={`${result.final_override_percentage ?? ''}-${String(open)}`}
            result={result}
            onDone={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

function OfficialGradeForm({ result, onDone }: { result: CourseResult; onDone: () => void }) {
  const id = useId()
  const queryClient = useQueryClient()
  const [text, setText] = useState(
    result.final_override_percentage === null ? '' : String(result.final_override_percentage),
  )
  const [touched, setTouched] = useState(false)
  const update = useMutation({
    ...gradingCourseResultUpdateMutation(),
    onError: toastError,
    onSuccess: (saved) => {
      putInGradebook(queryClient, saved.course_id, { result: saved })
      invalidateGrading(queryClient)
      onDone()
    },
  })
  const value = parseDecimal(text)
  const invalid = value === null || value > 1000
  const submit = (event: FormEvent) => {
    event.preventDefault()
    setTouched(true)
    if (invalid) return
    update.mutate({
      path: { course_id: result.course_id },
      body: { final_override_percentage: value },
    })
  }
  return (
    <form onSubmit={submit} noValidate>
      <FieldGroup>
        <Field data-invalid={touched && invalid ? true : undefined}>
          <FieldLabel htmlFor={`${id}-official`}>{m.grading_percentage()}</FieldLabel>
          <Input
            id={`${id}-official`}
            inputMode="decimal"
            placeholder={m.grading_official_placeholder()}
            value={text}
            aria-invalid={touched && invalid ? true : undefined}
            aria-describedby={touched && invalid ? `${id}-official-error` : undefined}
            onChange={(event) => setText(event.target.value)}
          />
          {touched && invalid ? (
            <FieldError id={`${id}-official-error`}>{m.grading_official_invalid()}</FieldError>
          ) : null}
        </Field>
        <DialogFooter>
          <DialogClose
            render={<Button type="button" variant="outline" disabled={update.isPending} />}
          >
            {m.common_cancel()}
          </DialogClose>
          <Button type="submit" disabled={update.isPending}>
            {update.isPending ? m.common_saving() : m.common_save()}
          </Button>
        </DialogFooter>
      </FieldGroup>
    </form>
  )
}

/** A pass/fail course's official result, which replaces what its gradebook adds up to. */
function OfficialResultForm({ result, onDone }: { result: CourseResult; onDone: () => void }) {
  const queryClient = useQueryClient()
  const [value, setValue] = useState<'pass' | 'fail'>(result.pass_fail_result ?? 'pass')
  const update = useMutation({
    ...gradingCourseResultUpdateMutation(),
    onError: toastError,
    onSuccess: (saved) => {
      putInGradebook(queryClient, saved.course_id, { result: saved })
      invalidateGrading(queryClient)
      onDone()
    },
  })
  const submit = (event: FormEvent) => {
    event.preventDefault()
    update.mutate({ path: { course_id: result.course_id }, body: { pass_fail_result: value } })
  }
  return (
    <form onSubmit={submit}>
      <FieldGroup>
        <ToggleGroup
          aria-label={m.grading_official_result()}
          className={cn(SEGMENTED, 'w-full')}
          value={[value]}
          onValueChange={([next]) => next && setValue(next as 'pass' | 'fail')}
        >
          <ToggleGroupItem value="pass" className={cn(SEGMENT, 'flex-1')}>
            {m.grading_pass()}
          </ToggleGroupItem>
          <ToggleGroupItem value="fail" className={cn(SEGMENT, 'flex-1')}>
            {m.grading_fail()}
          </ToggleGroupItem>
        </ToggleGroup>
        <DialogFooter>
          <DialogClose
            render={<Button type="button" variant="outline" disabled={update.isPending} />}
          >
            {m.common_cancel()}
          </DialogClose>
          <Button type="submit" disabled={update.isPending}>
            {update.isPending ? m.common_saving() : m.common_save()}
          </Button>
        </DialogFooter>
      </FieldGroup>
    </form>
  )
}
