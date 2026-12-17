import type { UserOut } from '@semestra/api-client'
import { accountProfileGetQueryKey } from '@semestra/api-client/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { claimKeptQueries, forgetKeptQueries, stopKeeping } from '@/app/kept-queries'
import { resetUiPrefs } from '@/app/ui-pref'

/**
 * The account each page has shown (by its query cache), from its first confirmed answer until it
 * signs out. Another one confirmed on the same page (signed out and in as someone else in another
 * tab) is a switch of accounts.
 */
const shown = new WeakMap<QueryClient, string>()

/**
 * Makes what the browser keeps between visits this account's: reads and UI state another account
 * kept here are deleted, and what this page shows of them starts over. Called as soon as the
 * server says who is signed in: on opening the app, and on signing in, before going anywhere.
 * When this page already showed another account, everything it holds (the cache, UI state,
 * unsaved input) is that account's: it keeps nothing more and opens the app afresh, as the
 * session-expired dialog does when someone else signs in.
 */
export async function claimAccount(queryClient: QueryClient, userId: string): Promise<void> {
  const before = shown.get(queryClient)
  if (before !== undefined && before !== userId) {
    stopKeeping()
    window.location.assign('/')
    return
  }
  shown.set(queryClient, userId)
  if (!(await claimKeptQueries(userId, queryClient))) return
  resetUiPrefs(queryClient)
  void queryClient.resetQueries({ queryKey: ['ui-pref'] })
}

/** A sign-in succeeded (any method): call before going on, so nothing shows another account's. */
export async function signedIn(queryClient: QueryClient, user: UserOut): Promise<void> {
  await claimAccount(queryClient, user.id)
  queryClient.setQueryData(accountProfileGetQueryKey(), user)
}

/**
 * This page signed out (or found its session gone): the next account to sign in on it is not a
 * switch. What the browser kept of the account is deleted in the background: nothing more is
 * read or kept from now, and leaving does not wait for IndexedDB.
 */
export function signedOut(queryClient: QueryClient): void {
  shown.delete(queryClient)
  void forgetKeptQueries()
}
