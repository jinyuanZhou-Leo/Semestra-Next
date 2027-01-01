import type { UserOut } from '@semestra/api-client'
import { accountProfileGetQueryKey } from '@semestra/api-client/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { endAccount } from '@/app/account-end'
import { claimKeptQueries, forgetKeptQueries } from '@/app/kept-queries'
import { resetUiPrefs } from '@/app/ui-pref'

/**
 * The account each page has shown (by its query cache), from its first answer the server
 * confirmed until it signs out. Another one confirmed on the same page (signed out and in as
 * someone else in another tab, or in the session-expired dialog) is a switch of accounts. A copy
 * kept from the last visit is not confirmed and never recorded: the server may answer with
 * someone else, which is then the first account this page shows, not a switch.
 */
const shown = new WeakMap<QueryClient, string>()

/**
 * Makes what the browser keeps between visits this account's: reads and UI state another account
 * kept here are deleted, and what this page shows of them starts over. Called with the server's
 * answer for who is signed in (never a kept copy): on opening the app, and on signing in, before
 * going anywhere. Once per account and page. When this page already showed another account,
 * everything it holds (the cache, UI state, unsaved input) is that account's: it keeps nothing
 * more, deletes what the browser kept unless it is already the new account's (waiting
 * `SHORT_WAIT_MS` at most), and opens the app afresh, which then shows the new account only; the
 * returned promise then never settles, so its caller goes no further.
 */
export async function claimAccount(queryClient: QueryClient, userId: string): Promise<void> {
  const before = shown.get(queryClient)
  if (before === userId) return
  shown.set(queryClient, userId)
  if (before !== undefined) {
    // What the last account left under way (uploads) is not for the new one; nor may the browser
    // ask about it, which would let this page stay.
    endAccount()
    // Once: this page shows the new account's from the reload on. Never resolves: what was to
    // follow (going on, retrying what failed for the last account) is the reloaded page's.
    await forgetKeptQueries(userId)
    window.location.assign('/')
    return new Promise<never>(() => undefined)
  }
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
 * switch. What it left under way is dropped (`onAccountEnd`). What the browser kept of the account is deleted in the background: nothing more is
 * read or kept from now, and leaving does not wait for IndexedDB.
 */
export function signedOut(queryClient: QueryClient): void {
  shown.delete(queryClient)
  endAccount()
  void forgetKeptQueries()
}
