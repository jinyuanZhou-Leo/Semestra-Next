import type { ExportOut } from '@semestra/api-client'
import { portabilityExportStartMutation } from '@semestra/api-client/react-query'
import { useMutation } from '@tanstack/react-query'
import { type FormEvent, useId, useState } from 'react'
import { errorMessage } from '@/lib/errors'
import { focusOnMount } from '@/lib/focus'
import { needsReauth, ReauthGate, useReauthRequired } from '@/modules/auth/components/ReauthGate'
import { weakPasswordError } from '@/modules/auth/components/weak-password'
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
import { Field, FieldDescription, FieldError, FieldLabel } from '@/ui/field'
import { Input } from '@/ui/input'

type Props = {
  open: boolean
  onOpenChange: (open: boolean) => void
  includeFiles: boolean
  onStarted: (started: ExportOut) => void
}

/** The password a backup's API keys and LMS sign-ins are encrypted with; exports once it is set. */
export function BackupPasswordDialog({ open, onOpenChange, ...form }: Props) {
  // It stays open while the export is asked for: closing would not take the export back.
  const [sending, setSending] = useState(false)
  return (
    <Dialog open={open} onOpenChange={(next) => !sending && onOpenChange(next)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{m.portability_password_dialog_title()}</DialogTitle>
          <DialogDescription>{m.portability_password_desc()}</DialogDescription>
        </DialogHeader>
        {/* Unmounts with the dialog's content: a closed dialog keeps no password. */}
        <PasswordForm {...form} onSending={setSending} />
      </DialogContent>
    </Dialog>
  )
}

function PasswordForm({
  includeFiles,
  onStarted,
  onSending,
}: Pick<Props, 'includeFiles' | 'onStarted'> & { onSending: (sending: boolean) => void }) {
  const id = useId()
  const [password, setPassword] = useState('')
  const [again, setAgain] = useState('')
  const [left, setLeft] = useState(false)
  const start = useMutation({
    ...portabilityExportStartMutation(),
    onMutate: () => onSending(true),
    onSuccess: onStarted,
    onSettled: () => onSending(false),
  })
  const reauth = useReauthRequired(start.error)
  const weak = weakPasswordError(start.error)
  const matches = password === again
  const differs = left && again !== '' && !matches
  const send = () =>
    start.mutate({ body: { include_files: includeFiles, credentials_password: password } })
  const submit = (event: FormEvent) => {
    event.preventDefault()
    setLeft(true)
    if (password && matches && !reauth && !start.isPending) send()
  }

  return (
    <form onSubmit={submit} noValidate className="grid gap-6">
      <ReauthGate error={start.error} onVerified={send} className="gap-4">
        <Field data-invalid={weak ? true : undefined}>
          <FieldLabel htmlFor={`${id}-password`}>{m.portability_password_label()}</FieldLabel>
          <Input
            id={`${id}-password`}
            type="password"
            autoComplete="new-password"
            maxLength={256}
            ref={focusOnMount}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={weak ? true : undefined}
            aria-describedby={`${id}-hint`}
          />
          {weak ? (
            <FieldError id={`${id}-hint`}>{weak}</FieldError>
          ) : (
            <FieldDescription id={`${id}-hint`}>{m.auth_password_rule()}</FieldDescription>
          )}
        </Field>
        <Field data-invalid={differs ? true : undefined}>
          <FieldLabel htmlFor={`${id}-again`}>{m.portability_password_again()}</FieldLabel>
          <Input
            id={`${id}-again`}
            type="password"
            autoComplete="new-password"
            maxLength={256}
            value={again}
            onChange={(e) => setAgain(e.target.value)}
            onBlur={() => setLeft(true)}
            aria-invalid={differs ? true : undefined}
            aria-describedby={differs ? `${id}-differs` : undefined}
          />
          {differs ? (
            <FieldError id={`${id}-differs`}>{m.portability_password_differs()}</FieldError>
          ) : null}
        </Field>
        {start.error && !weak && !needsReauth(start.error) ? (
          <FieldError>{errorMessage(start.error)}</FieldError>
        ) : null}
      </ReauthGate>
      <DialogFooter>
        <DialogClose disabled={start.isPending} render={<Button type="button" variant="outline" />}>
          {m.common_cancel()}
        </DialogClose>
        <Button type="submit" disabled={!password || !matches || reauth || start.isPending}>
          {m.portability_export_action()}
        </Button>
      </DialogFooter>
    </form>
  )
}
