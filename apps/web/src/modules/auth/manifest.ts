import type { UserOut } from '@semestra/api-client'
import {
  accountPasskeyListOptions,
  accountReauthStatusOptions,
  accountSessionListOptions,
  authConfigOptions,
} from '@semestra/api-client/react-query'
import { KeyRound, MonitorSmartphone, ShieldCheck, UserRound, LogOut } from 'lucide-react'
import { defineModule, preloadable } from '@/app/extensions'
import { m } from '@/paraglide/messages'

/** The rows settings search finds in the sections, loaded when the search box is focused. */
const searchRows = () => import('./settings/search')

/** The desktop app's account has no way in but the app (M19 §4): nothing to sign in with or out of. */
const signsIn = (user: UserOut) => user.signs_in

/** M01 认证与账户: its sections live in the "Account" group of the settings pages (M11). */
export default defineModule({
  id: 'auth',
  kind: 'core',
  name: m.auth_name,
  description: m.auth_description,
  icon: UserRound,
  // A device signed in to this account: the open sign-in devices list shows it.
  realtimeInvalidations: {
    'auth.session.created': ['accountSessionList'],
    // The profile or a sign-in method changed (in another tab, too): the name and avatar shown
    // everywhere, and the passkeys list.
    'auth.account.updated': ['accountProfileGet', 'accountPasskeyList'],
  },
  settingsSections: [
    {
      id: 'profile',
      level: 'account',
      group: 'account',
      title: m.auth_account_profile_title,
      icon: UserRound,
      order: 10,
      component: preloadable(() =>
        import('./settings/sections').then((s) => ({ default: s.ProfileSettings })),
      ),
      search: () => searchRows().then((s) => s.profile),
    },
    {
      id: 'sign-in',
      level: 'account',
      group: 'account',
      title: m.auth_account_signin_title,
      icon: ShieldCheck,
      order: 20,
      shown: signsIn,
      component: preloadable(() =>
        import('./settings/sections').then((s) => ({ default: s.SignInMethodsSettings })),
      ),
      search: () => searchRows().then((s) => s.signIn),
      prefetch: (_scope, queryClient) => queryClient.ensureQueryData(authConfigOptions()),
    },
    {
      id: 'passkeys',
      level: 'account',
      group: 'account',
      title: m.auth_passkeys_title,
      icon: KeyRound,
      order: 25,
      shown: signsIn,
      component: preloadable(() =>
        import('./settings/sections').then((s) => ({ default: s.PasskeysSettings })),
      ),
      // The user's passkeys: found by the section's title.
      search: null,
      // The reauth status too: "Add passkey" opens on the confirmation when one is due.
      prefetch: (_scope, queryClient) =>
        Promise.all([
          queryClient.ensureQueryData(accountPasskeyListOptions()),
          queryClient.ensureQueryData(accountReauthStatusOptions()),
        ]),
    },
    {
      id: 'sessions',
      level: 'account',
      group: 'account',
      title: m.auth_account_sessions_title,
      icon: MonitorSmartphone,
      order: 30,
      shown: signsIn,
      component: preloadable(() =>
        import('./settings/sections').then((s) => ({ default: s.SessionsSettings })),
      ),
      search: () => searchRows().then((s) => s.sessions),
      prefetch: (_scope, queryClient) => queryClient.ensureQueryData(accountSessionListOptions()),
    },
    {
      id: 'sign-out',
      level: 'account',
      untitled: true,
      group: 'account',
      title: m.auth_account_signout,
      icon: LogOut,
      order: 890,
      shown: signsIn,
      component: preloadable(() =>
        import('./settings/sections').then((s) => ({ default: s.SignOutSettings })),
      ),
      search: () => searchRows().then((s) => s.signOut),
    },
  ],
})
