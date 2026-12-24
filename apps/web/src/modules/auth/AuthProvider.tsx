import {
  accountProfileGetOptions,
  accountProfileGetQueryKey,
  authLogoutMutation,
} from '@semestra/api-client/react-query'
import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useEffect, type ReactNode } from 'react'
import { toApiError } from '@/app/api'
import { clearCollapsedMirror } from '@/app/boot'
import { isKeptCopy } from '@/app/kept-queries'
import { setSignedIn } from '@/app/session-expiry'
import { flushUiPrefs, resetUiPrefs } from '@/app/ui-pref'
import { hasOwnWindow } from '@/lib/desktop'
import { toastError } from '@/lib/errors'
import { dropCompletions, flushCompletions } from '@/modules/tasks/completion'
import { SessionExpiredDialog } from './components/SessionExpiredDialog'
import { claimAccount, signedOut } from './sign-in'
import { AuthContext, type AuthState } from './useAuth'

/** Loads the current user once at startup and hosts the "session expired" dialog. */
export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const me = useQuery({ ...accountProfileGetOptions(), retry: false, staleTime: 60_000 })
  const { mutateAsync: logOut } = useMutation(authLogoutMutation())

  const user = me.data

  // Until the server answers, the account shown may be the one kept from last time (`keptQueries`).
  // Only a confirmed session can "expire" (the dialog keeps unsaved input). A kept one the server
  // turns down (signed out elsewhere, revoked) shows nothing more: it is deleted and sign-in opens.
  // (`dataUpdatedAt` changes when it does, also with the same account.)
  const { dataUpdatedAt, error } = me
  useEffect(() => {
    const kept = dataUpdatedAt > 0 && isKeptCopy(queryClient, accountProfileGetQueryKey())
    setSignedIn(user !== undefined && !kept)
    if (kept && error && toApiError(error).status === 401) {
      const here = window.location.pathname + window.location.search
      void leave(queryClient, navigate, `/login?redirect=${encodeURIComponent(here)}`)
    }
  }, [user, dataUpdatedAt, error, queryClient, navigate])
  // Reads kept in the browser belong to one account: another one signing in here drops them first,
  // and another one confirmed on this page reloads it (`claimAccount`). Only the server's answer
  // says who that is, never the copy kept from the last visit (another account's, when someone
  // else signed in since): checked again with each answer (`dataUpdatedAt`).
  const userId = user?.id
  useEffect(() => {
    if (userId && dataUpdatedAt > 0 && !isKeptCopy(queryClient, accountProfileGetQueryKey()))
      void claimAccount(queryClient, userId)
  }, [userId, dataUpdatedAt, queryClient])

  // The React Compiler memoizes this; no manual useMemo.
  const value: AuthState = {
    user,
    isLoading: me.isPending,
    signOut: async ({ to = '/login', flush = true } = {}) => {
      // Interface state changed in the last moments belongs to this session: save it first.
      // So are tasks checked off in the last seconds, still waiting in place.
      if (flush) await Promise.all([flushUiPrefs(queryClient), flushCompletions()])
      else {
        dropCompletions()
        setSignedIn(false) // the session is already gone; a 401 now is not "expired"
      }
      try {
        await logOut({})
      } catch (err) {
        // The HttpOnly cookie can only be cleared by the server. A 401 means the session is
        // already gone; anything else (network, 5xx) leaves it usable, so stay put and say so.
        if (toApiError(err).status !== 401) {
          toastError(err)
          return
        }
      }
      await leave(queryClient, navigate, to)
    },
  }

  return (
    <AuthContext.Provider value={value}>
      {children}
      <SessionExpiredDialog />
    </AuthContext.Provider>
  )
}

/**
 * Leaves the signed-in app: what this browser kept of the account goes (in the background:
 * IndexedDB may be slow or never answer), then `to` opens.
 */
async function leave(
  queryClient: QueryClient,
  navigate: ReturnType<typeof useNavigate>,
  to: string,
): Promise<void> {
  setSignedIn(false)
  // Loaded with the signed-in app; the sign-in page has no use for it.
  void import('@/modules/notifications/push').then(
    (push) => push.forgetDevice(),
    () => undefined,
  )
  signedOut(queryClient)
  clearCollapsedMirror()
  queryClient.clear()
  resetUiPrefs(queryClient)
  // The app closes its other windows, this one with them, and goes on in the main one (M19 §6).
  if (hasOwnWindow(window.location.pathname)) window.location.assign(to)
  else await navigate({ href: to })
}
