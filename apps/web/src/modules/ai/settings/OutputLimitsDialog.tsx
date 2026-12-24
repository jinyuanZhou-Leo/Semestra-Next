import type { Assignment } from '@semestra/api-client'
import {
  aiAssignmentGetOptions,
  aiAssignmentUpdateParamsMutation,
} from '@semestra/api-client/react-query'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { SettingRow, SettingsGroup } from '@/app/settings'
import type { AiPurpose } from '@/hooks/use-ai-status'
import { toastError } from '@/lib/errors'
import { m } from '@/paraglide/messages'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/ui/dialog'
import { FieldError } from '@/ui/field'
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from '@/ui/input-group'
import { ScrollArea } from '@/ui/scroll-area'
import { PURPOSE_TITLES } from '../labels'
import { invalidateAi } from '../queries'

const MAX_OUTPUT_TOKENS = 200_000

/** One task's own output limit, kept whichever model serves it (Auto too). */
function MaxOutputRow({ assignment }: { assignment: Assignment }) {
  const queryClient = useQueryClient()
  const purpose = assignment.purpose as AiPurpose
  const id = `ai-max-output-${purpose}`
  const saved = assignment.params.max_tokens ?? null
  const [draft, setDraft] = useState(saved?.toString() ?? '')
  const update = useMutation({
    ...aiAssignmentUpdateParamsMutation(),
    onSuccess: (assignments) => {
      queryClient.setQueryData(aiAssignmentGetOptions().queryKey, assignments)
      invalidateAi(queryClient)
    },
    onError: toastError,
  })
  const tokens = draft.trim() === '' ? null : Number(draft)
  const valid =
    tokens === null || (Number.isInteger(tokens) && tokens >= 1 && tokens <= MAX_OUTPUT_TOKENS)
  const save = () => {
    if (valid && tokens !== saved) {
      update.mutate({ body: { purpose, params: { ...assignment.params, max_tokens: tokens } } })
    }
  }
  return (
    <SettingRow
      label={PURPOSE_TITLES[purpose]()}
      description={purpose === 'extraction' ? m.ai_models_max_output_extraction_hint() : null}
      htmlFor={id}
      note={valid ? null : <FieldError>{m.ai_models_max_output_invalid()}</FieldError>}
    >
      <InputGroup className="w-40">
        <InputGroupInput
          id={id}
          type="text"
          inputMode="numeric"
          placeholder={m.ai_models_max_output_default()}
          aria-invalid={valid ? undefined : true}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={save}
          onKeyDown={(event) => {
            if (event.key === 'Enter') save()
          }}
        />
        <InputGroupAddon align="inline-end">
          <InputGroupText>{m.ai_models_max_output_tokens()}</InputGroupText>
        </InputGroupAddon>
      </InputGroup>
    </SettingRow>
  )
}

/** How much a model may write in one answer, task by task; each is saved as it is entered. */
export function OutputLimitsDialog({
  open,
  onOpenChange,
  assignments,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  assignments: readonly Assignment[]
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{m.ai_models_max_output()}</DialogTitle>
          <DialogDescription>{m.ai_models_max_output_hint()}</DialogDescription>
        </DialogHeader>
        <ScrollArea>
          <SettingsGroup>
            {assignments.map((assignment) => (
              <MaxOutputRow key={assignment.purpose} assignment={assignment} />
            ))}
          </SettingsGroup>
        </ScrollArea>
      </DialogContent>
    </Dialog>
  )
}
