import type { UserOut } from '@semestra/api-client'
import {
  accountEmailChangeConfirmMutation,
  accountEmailChangeStartMutation,
  accountGoogleLinkMutation,
  accountGoogleUnlinkMutation,
  accountProfileGetQueryKey,
  accountPasswordChangeMutation,
  authConfigOptions,
} from '@semestra/api-client/react-query'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useId, useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { SettingsGroup, useSearchTarget } from '@/app/settings'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { COLLAPSE } from '@/lib/collapse'
import { errorMessage, toastError } from '@/lib/errors'
import { weakPasswordError } from '@/modules/auth/components/weak-password'
import { ReauthGate, needsReauth, useReauthRequired } from '@/modules/auth/components/ReauthGate'
import { focusOnMount } from '@/lib/focus'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Collapsible, CollapsibleContent } from '@/ui/collapsible'
import { Field, FieldDescription, FieldError, FieldLabel, FieldSet } from '@/ui/field'
import { Input } from '@/ui/input'
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from '@/ui/item'
import { CodeStep } from '../components/CodeStep'
import { GoogleSignInButton } from '../components/GoogleSignInButton'

function useUserCache() {
  const queryClient = useQueryClient()
  return (user: UserOut) => queryClient.setQueryData(accountProfileGetQueryKey(), user)
}

function EmailRow({ user }: { user: UserOut }) {
  const searchTarget = useSearchTarget('email')
  const setUser = useUserCache()
  const id = useId()
  const [editing, setEditing] = useState(false)
  const [newEmail, setNewEmail] = useState('')
  const [sentTo, setSentTo] = useState<string | null>(null)
  const [code, setCode] = useState('')
  const [resendAt, setResendAt] = useState(0)
  const start = useMutation({
    ...accountEmailChangeStartMutation(),
    onSuccess: (data, variables) => {
      setSentTo(variables.body.new_email)
      setResendAt(Date.now() + data.resend_in_seconds * 1000)
    },
    // Sending again after the sign-in check lapsed: back to the form, which asks for it.
    onError: (err) => {
      if (needsReauth(err)) setSentTo(null)
    },
  })
  const reauth = useReauthRequired(start.error)
  const confirm = useMutation({
    ...accountEmailChangeConfirmMutation(),
    onSuccess: (data) => {
      setUser(data)
      toast.success(m.auth_account_email_changed())
      close()
    },
    onError: () => setCode(''),
  })

  // The form stays as it was while it folds away; it starts over when opened again.
  const close = () => setEditing(false)
  const open = () => {
    setSentTo(null)
    setNewEmail('')
    setCode('')
    start.reset()
    confirm.reset()
    setEditing(true)
  }

  // Also sent again once the user confirms it's them: with the address the form shows by then.
  const save = () => {
    const target = newEmail.trim()
    if (target) start.mutate({ body: { new_email: target } })
  }
  const send = (e: FormEvent) => {
    e.preventDefault()
    if (!reauth) save()
  }

  return (
    <Collapsible open={editing}>
      <Item {...searchTarget}>
        <ItemContent className="min-w-0">
          <ItemTitle>{m.auth_account_email_row()}</ItemTitle>
          <ItemDescription className="truncate">{user.email}</ItemDescription>
        </ItemContent>
        {editing ? null : (
          <ItemActions>
            <Button variant="outline" size="sm" onClick={open}>
              {m.auth_account_email_change()}
            </Button>
          </ItemActions>
        )}
      </Item>
      <CollapsibleContent className={COLLAPSE}>
        {!sentTo ? (
          <form
            onSubmit={send}
            className="mx-4 mb-4 space-y-3 rounded-2xl bg-muted/50 p-4"
            noValidate
          >
            <FieldSet disabled={start.isPending} className="gap-3">
              <ReauthGate
                error={start.error}
                onVerified={save}
                onCancel={close}
                plain
                className="gap-3"
              >
                <Field>
                  <FieldLabel htmlFor={id}>{m.auth_account_email_new_label()}</FieldLabel>
                  <Input
                    id={id}
                    type="email"
                    autoComplete="email"
                    ref={focusOnMount}
                    value={newEmail}
                    onChange={(e) => setNewEmail(e.target.value)}
                  />
                </Field>
                <FieldError>
                  {start.error && !needsReauth(start.error) ? errorMessage(start.error) : null}
                </FieldError>
                <div className="flex gap-2">
                  <Button type="submit" disabled={!newEmail.trim() || reauth}>
                    {start.isPending ? m.auth_sending() : m.auth_account_email_send_code()}
                  </Button>
                  <Button type="button" variant="ghost" onClick={close}>
                    {m.common_cancel()}
                  </Button>
                </div>
              </ReauthGate>
            </FieldSet>
          </form>
        ) : (
          <div className="mx-4 mb-4 space-y-3 rounded-2xl bg-muted/50 p-4">
            <p className="text-sm">{m.auth_account_email_code_sent({ email: sentTo ?? '' })}</p>
            <CodeStep
              code={code}
              onCodeChange={setCode}
              onComplete={(value) => confirm.mutate({ body: { code: value } })}
              verifying={confirm.isPending}
              error={confirm.error ?? start.error}
              resendAt={resendAt}
              resending={start.isPending}
              onResend={() => {
                confirm.reset()
                setCode('')
                start.mutate({ body: { new_email: sentTo } })
              }}
            >
              <Button
                type="button"
                variant="link"
                size="sm"
                onClick={close}
                disabled={confirm.isPending}
              >
                {m.common_cancel()}
              </Button>
            </CodeStep>
          </div>
        )}
      </CollapsibleContent>
    </Collapsible>
  )
}

function PasswordRow({ user }: { user: UserOut }) {
  const searchTarget = useSearchTarget('password')
  const setUser = useUserCache()
  const id = useId()
  const [editing, setEditing] = useState(false)
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const change = useMutation({
    ...accountPasswordChangeMutation(),
    onSuccess: (data) => {
      setUser(data)
      toast.success(m.auth_account_password_changed())
      close()
    },
  })

  const close = () => setEditing(false)
  const open = () => {
    setCurrent('')
    setNext('')
    change.reset()
    setEditing(true)
  }

  const reauth = useReauthRequired(change.error, !user.has_password)
  const weak = weakPasswordError(change.error)
  const save = () => {
    if (!next) return
    change.mutate({
      body: { current_password: user.has_password ? current : null, new_password: next },
    })
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    save()
  }

  return (
    <Collapsible open={editing}>
      <Item {...searchTarget}>
        <ItemContent className="min-w-0">
          <ItemTitle>{m.auth_account_password_row()}</ItemTitle>
          <ItemDescription>
            {user.has_password ? m.auth_account_password_set() : m.auth_account_password_not_set()}
          </ItemDescription>
        </ItemContent>
        {editing ? null : (
          <ItemActions>
            <Button variant="outline" size="sm" onClick={open}>
              {user.has_password
                ? m.auth_account_password_change_action()
                : m.auth_account_password_set_action()}
            </Button>
          </ItemActions>
        )}
      </Item>
      <CollapsibleContent className={COLLAPSE}>
        <form
          onSubmit={submit}
          className="mx-4 mb-4 space-y-3 rounded-2xl bg-muted/50 p-4"
          noValidate
        >
          <FieldSet disabled={change.isPending} className="gap-3">
            {/* Only a first password needs a recent check; changing one asks for the old one. */}
            <ReauthGate
              error={change.error}
              enabled={!user.has_password}
              onVerified={save}
              onCancel={close}
              plain
              className="gap-3"
            >
              {user.has_password ? (
                <Field>
                  <FieldLabel htmlFor={`${id}-current`}>
                    {m.auth_account_password_current()}
                  </FieldLabel>
                  <Input
                    id={`${id}-current`}
                    type="password"
                    autoComplete="current-password"
                    ref={focusOnMount}
                    value={current}
                    onChange={(e) => setCurrent(e.target.value)}
                  />
                </Field>
              ) : null}
              <Field data-invalid={weak ? true : undefined}>
                <FieldLabel htmlFor={`${id}-new`}>{m.auth_account_password_new()}</FieldLabel>
                <Input
                  id={`${id}-new`}
                  type="password"
                  autoComplete="new-password"
                  ref={!user.has_password ? focusOnMount : undefined}
                  value={next}
                  onChange={(e) => setNext(e.target.value)}
                  aria-invalid={weak ? true : undefined}
                  aria-describedby={`${id}-new-hint`}
                />
                {weak ? (
                  <FieldError id={`${id}-new-hint`}>{weak}</FieldError>
                ) : (
                  <FieldDescription id={`${id}-new-hint`}>
                    {m.auth_password_rule()}
                  </FieldDescription>
                )}
              </Field>
              <FieldError>
                {change.error && !weak && !needsReauth(change.error)
                  ? errorMessage(change.error)
                  : null}
              </FieldError>
              <div className="flex gap-2">
                <Button type="submit" disabled={!next || reauth}>
                  {change.isPending ? m.common_saving() : m.common_save()}
                </Button>
                <Button type="button" variant="ghost" onClick={close}>
                  {m.common_cancel()}
                </Button>
              </div>
            </ReauthGate>
          </FieldSet>
        </form>
      </CollapsibleContent>
    </Collapsible>
  )
}

function GoogleRow({ user, clientId }: { user: UserOut; clientId: string | null | undefined }) {
  const searchTarget = useSearchTarget('google')
  const setUser = useUserCache()
  const [confirming, setConfirming] = useState(false)
  const link = useMutation({
    ...accountGoogleLinkMutation(),
    onSuccess: (data) => {
      setUser(data)
      toast.success(m.auth_account_google_linked_done())
    },
  })
  const unlink = useMutation({
    ...accountGoogleUnlinkMutation(),
    onSuccess: (data) => {
      setUser(data)
      setConfirming(false)
    },
    onError: (err) => {
      setConfirming(false)
      toastError(err)
    },
  })

  const identity = user.identities.find((i) => i.provider === 'google')
  return (
    <div>
      <Item {...searchTarget}>
        <ItemContent className="min-w-0">
          <ItemTitle>{m.auth_account_google_row()}</ItemTitle>
          <ItemDescription>
            {identity
              ? m.auth_account_google_linked({ email: identity.email })
              : m.auth_account_google_not_linked()}
          </ItemDescription>
        </ItemContent>
        {identity ? (
          <ItemActions>
            <Button variant="destructive" size="sm" onClick={() => setConfirming(true)}>
              {m.auth_account_google_unlink()}
            </Button>
          </ItemActions>
        ) : clientId ? (
          <ItemActions>
            <GoogleSignInButton
              clientId={clientId}
              variant="inline"
              onCredential={(idToken) => link.mutate({ body: { id_token: idToken } })}
            />
          </ItemActions>
        ) : null}
      </Item>
      {/* Folds open like the other rows' forms: Google's button gives no chance to ask first.
          Its credential is still valid, so it is linked once the user confirms it's them. */}
      <Collapsible open={needsReauth(link.error)}>
        <CollapsibleContent className={COLLAPSE}>
          <div className="mx-4 mb-4">
            <ReauthGate
              error={link.error}
              enabled={false}
              onVerified={() => link.variables && link.mutate(link.variables)}
            >
              {null}
            </ReauthGate>
          </div>
        </CollapsibleContent>
      </Collapsible>
      {link.error && !needsReauth(link.error) ? (
        <FieldError className="mx-4 mb-3">{errorMessage(link.error)}</FieldError>
      ) : null}
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={m.auth_account_google_unlink_title()}
        description={m.auth_account_google_unlink_desc()}
        confirmLabel={m.auth_account_google_unlink()}
        pending={unlink.isPending}
        onConfirm={() => unlink.mutate({})}
      />
    </div>
  )
}

export function SignInMethodsSection({ user }: { user: UserOut }) {
  const config = useQuery(authConfigOptions())
  const clientId = config.data?.google_client_id
  const hasGoogle = user.identities.some((i) => i.provider === 'google') || Boolean(clientId)
  return (
    <SettingsGroup>
      <EmailRow user={user} />
      <PasswordRow user={user} />
      {hasGoogle ? <GoogleRow user={user} clientId={clientId} /> : null}
    </SettingsGroup>
  )
}
