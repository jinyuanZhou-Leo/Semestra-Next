import type { UserOut } from '@semestra/api-client'
import { accountProfileGetQueryKey } from '@semestra/api-client/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { claimKeptQueries } from '@/app/kept-queries'
import { resetUiPrefs } from '@/app/ui-pref'

/**
 * Makes what the browser keeps between visits this account's: reads and UI state another account
 * kept here are deleted, and what this page shows of them starts over. Called as soon as the
 * server says who is signed in: on opening the app, and on signing in, before going anywhere.
 */
export async function claimAccount(queryClient: QueryClient, userId: string): Promise<void> {
  if (!(await claimKeptQueries(userId, queryClient))) return
  resetUiPrefs(queryClient)
  void queryClient.resetQueries({ queryKey: ['ui-pref'] })
}

/** A sign-in succeeded (any method): call before going on, so nothing shows another account's. */
export async function signedIn(queryClient: QueryClient, user: UserOut): Promise<void> {
  await claimAccount(queryClient, user.id)
  queryClient.setQueryData(accountProfileGetQueryKey(), user)
}
