import { settingsPreferenceGetOptions } from '@semestra/api-client/react-query'
import { createFileRoute, redirect } from '@tanstack/react-router'
import { isPhone } from '@/app/mobile/phone'
import { reloadOnceIfMissing } from '@/app/reload-once'
import { requireSignIn } from '@/modules/auth/redirect'

/**
 * The Program's own address, where `/` and the installed app go: it opens the start page the user
 * chose (M11 `start_page`, Today by default). The Program's board is the "summary" page. On a
 * phone the phone shell picks among its own pages (M17).
 */
export const Route = createFileRoute('/_authed/p/$programId/')({
  beforeLoad: async ({ context: { queryClient }, params: { programId }, location }) => {
    if (isPhone()) return
    // The session check (this runs before `/_authed`'s loader), the preferences and the code that
    // picks the page start together. That code is imported here, not at the top: its date code
    // (date-fns) is not for the sign-in page, which loads this file (`loginBudget` in vite.config.ts).
    // A chunk missing after a deploy reloads the page once, as `loadRegistry` does, and the route
    // keeps waiting meanwhile; any other failure is reported below, after the session check.
    const startPage = import('@/modules/academics/start-page').catch((error: unknown) => {
      if (reloadOnceIfMissing(error)) return new Promise<never>(() => {})
      throw error
    })
    startPage.catch(() => undefined)
    const signedIn = requireSignIn(queryClient, location.href)
    const preferences = queryClient
      .ensureQueryData(settingsPreferenceGetOptions())
      .catch(() => undefined)
    await signedIn
    const { startPagePath } = await startPage
    const href = await startPagePath(
      queryClient,
      programId,
      (await preferences)?.start_page ?? 'today',
    )
    // `?settings=` and `#section` ride along, so settings links still open the dialog.
    const carried = `${location.searchStr}${location.hash ? `#${location.hash}` : ''}`
    throw redirect({ href: `${href}${carried}`, replace: true })
  },
})
