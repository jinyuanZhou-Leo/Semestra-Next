import {
  accountProfileGetOptions,
  accountSessionListOptions,
  authConfigOptions,
} from '@semestra/api-client/react-query'
import type { SettingsSearchRow } from '@/app/extensions'
import { m } from '@/paraglide/messages'

// The rows settings search finds in this module's sections (M11 §5.2); each is the `searchId` of
// the row with the same name in the section.

export const profile: readonly SettingsSearchRow[] = [
  { id: 'avatar', label: m.auth_account_avatar_upload, keywords: ['avatar', '头像'] },
  { id: 'name', label: m.auth_display_name_label },
]

export const signIn: readonly SettingsSearchRow[] = [
  { id: 'email', label: m.auth_account_email_row },
  { id: 'password', label: m.auth_account_password_row },
  {
    id: 'google',
    label: m.auth_account_google_row,
    // On servers that offer Google sign-in, or for an account already linked to Google.
    available: async (_scope, queryClient) => {
      const [config, user] = await Promise.all([
        queryClient.ensureQueryData({ ...authConfigOptions(), retry: false }),
        queryClient.ensureQueryData({ ...accountProfileGetOptions(), retry: false }),
      ])
      return (
        Boolean(config.google_client_id) ||
        user.identities.some((identity) => identity.provider === 'google')
      )
    },
  },
]

export const sessions: readonly SettingsSearchRow[] = [
  {
    id: 'sign-out-others',
    label: m.auth_account_sessions_revoke_others,
    // While another device is signed in.
    available: async (_scope, queryClient) =>
      (
        await queryClient.ensureQueryData({ ...accountSessionListOptions(), retry: false })
      ).items.some((session) => !session.current),
  },
]

export const signOut: readonly SettingsSearchRow[] = [
  { id: 'sign-out', label: m.auth_account_signout },
]
