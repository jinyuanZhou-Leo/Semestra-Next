import type { UserOut } from '@semestra/api-client'
import {
  accountAvatarUploadMutation,
  accountProfileGetQueryKey,
  accountProfileUpdateMutation,
} from '@semestra/api-client/react-query'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Camera, Trash2 } from 'lucide-react'
import { useId, useRef, useState, type ChangeEvent } from 'react'
import { toast } from 'sonner'
import { SettingRow, SettingsGroup, useAutosave, useSearchTarget } from '@/app/settings'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { toastError } from '@/lib/errors'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { FieldError } from '@/ui/field'
import { Input } from '@/ui/input'
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from '@/ui/item'
import { Spinner } from '@/ui/spinner'
import { UserAvatar } from './UserAvatar'

const MAX_AVATAR_BYTES = 5 * 1024 * 1024
const AVATAR_TYPES = ['image/png', 'image/jpeg', 'image/webp']

export function ProfileSection({ user }: { user: UserOut }) {
  const avatarTarget = useSearchTarget('avatar')
  const queryClient = useQueryClient()
  const id = useId()
  const fileInput = useRef<HTMLInputElement>(null)
  const [name, setName] = useState(user.display_name)
  const [removing, setRemoving] = useState(false)
  const [left, setLeft] = useState(false)
  const update = useMutation({
    ...accountProfileUpdateMutation(),
    onSuccess: (data) => queryClient.setQueryData(accountProfileGetQueryKey(), data),
  })
  // Saved as typed, like every other text setting; the section header shows "Saved".
  const autosave = useAutosave<{ display_name: string }>({
    cached: accountProfileGetQueryKey(),
    save: (patch) => update.mutateAsync({ body: patch }),
  })
  const upload = useMutation({
    ...accountAvatarUploadMutation(),
    onSuccess: (data) => {
      queryClient.setQueryData(accountProfileGetQueryKey(), data)
      toast.success(m.auth_account_avatar_updated())
    },
    onError: toastError,
  })
  const removeAvatar = useMutation({
    ...accountProfileUpdateMutation(),
    onSuccess: (data) => {
      queryClient.setQueryData(accountProfileGetQueryKey(), data)
      setRemoving(false)
      toast.success(m.auth_account_avatar_removed())
    },
    onError: toastError,
  })

  const pick = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    if (file.size > MAX_AVATAR_BYTES) return void toast.error(m.error_auth_avatar_too_large())
    upload.mutate({ body: { file } })
  }

  // An empty name is not saved; say so once the field is left, not while typing.
  const emptyShown = left && !name.trim()
  const errorId = `${id}-error`

  const rename = (next: string) => {
    setName(next)
    if (next.trim()) autosave.queue({ display_name: next.trim() })
    else autosave.discard(['display_name'])
  }

  return (
    <>
      <SettingsGroup>
        <Item {...avatarTarget}>
          <ItemMedia>
            <UserAvatar
              name={user.display_name}
              src={user.avatar_url}
              size="lg"
              className="size-16 *:data-[slot=avatar-fallback]:text-xl"
            />
          </ItemMedia>
          <ItemContent className="min-w-0 basis-48">
            <ItemTitle className="truncate">{user.display_name}</ItemTitle>
            {user.email ? (
              <ItemDescription className="truncate">{user.email}</ItemDescription>
            ) : null}
          </ItemContent>
          <ItemActions>
            <input
              ref={fileInput}
              type="file"
              accept={AVATAR_TYPES.join(',')}
              className="hidden"
              onChange={pick}
            />
            <Button
              variant="outline"
              size="sm"
              disabled={upload.isPending}
              onClick={() => fileInput.current?.click()}
            >
              {upload.isPending ? <Spinner /> : <Camera />}
              {m.auth_account_avatar_upload()}
            </Button>
            {user.avatar_url ? (
              <Button
                variant="destructive"
                size="sm"
                disabled={upload.isPending}
                onClick={() => setRemoving(true)}
              >
                <Trash2 />
                {m.auth_account_avatar_remove()}
              </Button>
            ) : null}
          </ItemActions>
        </Item>
        <SettingRow
          searchId="name"
          label={m.auth_display_name_label()}
          htmlFor={id}
          note={
            emptyShown ? (
              <FieldError id={errorId}>
                {user.display_name
                  ? m.auth_display_name_kept({ name: user.display_name })
                  : m.auth_display_name_required()}
              </FieldError>
            ) : null
          }
        >
          <Input
            id={id}
            className="w-56"
            value={name}
            maxLength={60}
            aria-invalid={emptyShown ? true : undefined}
            aria-describedby={emptyShown ? errorId : undefined}
            onChange={(e) => rename(e.target.value)}
            onBlur={() => {
              setLeft(true)
              void autosave.flush()
            }}
          />
        </SettingRow>
      </SettingsGroup>
      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        title={m.auth_account_avatar_remove_title()}
        description={m.auth_account_avatar_remove_desc()}
        confirmLabel={m.auth_account_avatar_remove()}
        pending={removeAvatar.isPending}
        onConfirm={() => removeAvatar.mutate({ body: { avatar_url: null } })}
      />
    </>
  )
}
