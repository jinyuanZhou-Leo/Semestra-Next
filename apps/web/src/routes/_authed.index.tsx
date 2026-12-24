import {
  academicsProgramListOptions,
  settingsPreferenceGetOptions,
} from '@semestra/api-client/react-query'
import { createFileRoute, redirect } from '@tanstack/react-router'
import { serverQueryData } from '@/app/kept-queries'
import { reloadOnceIfMissing } from '@/app/reload-once'
import { unfinishedProgram } from '@/modules/academics/onboarding/progress'
import { pickProgram } from '@/modules/academics/queries'
import { requireSignIn } from '@/modules/auth/redirect'

/**
 * The installed app starts at `/?source=pwa` (M17 §5): the mark keeps the hosted site from sending
 * a launch without the session cookie to the landing page (`vercel.json`). It is not for the pages
 * after it.
 */
function withoutLaunchMark(searchStr: string): string {
  const params = new URLSearchParams(searchStr)
  if (params.get('source') !== 'pwa') return searchStr
  params.delete('source')
  const rest = params.toString()
  return rest ? `?${rest}` : ''
}

/**
 * `/` opens the remembered Program, else the first; without any, or while
 * the first one is still being set up, onboarding (M02 §5.7).
 */
export const Route = createFileRoute('/_authed/')({
  beforeLoad: async ({ context, location }) => {
    const { queryClient } = context
    // The session check (this runs before `/_authed`'s loader), the preferences and the Programs
    // start together; a failed request is reported after the session check.
    // Meanwhile the code of the page `/p/<id>/` picks (its date code is not for the sign-in page,
    // which loads this file: `loginBudget`) starts loading, so it is there when the redirect
    // comes instead of costing another round trip. Only a warm-up: `/p/<id>/` imports it itself
    // and reports a failure there; a chunk missing after a deploy reloads the page once.
    void import('@/modules/academics/start-page').catch((error: unknown) => {
      reloadOnceIfMissing(error)
    })
    const signedIn = requireSignIn(queryClient, location.href)
    // The server's answers, never the copies kept from the last visit (`serverQueryData`): a
    // Program deleted a moment ago, or on another device, must not be opened again, and the one
    // last opened on another device is the one to open.
    const preferences = serverQueryData(queryClient, settingsPreferenceGetOptions()).catch(
      () => undefined,
    )
    const listing = serverQueryData(queryClient, academicsProgramListOptions())
    listing.catch(() => undefined)
    await signedIn
    const programs = await listing
    // `?settings=` and `#section` ride along, so old settings links still open the dialog.
    const carried = `${withoutLaunchMark(location.searchStr)}${location.hash ? `#${location.hash}` : ''}`
    // What this browser remembers of it will do: `/onboarding` asks the server.
    const unfinished = await unfinishedProgram(queryClient, programs.items, { displayOnly: true })
    if (programs.items.length === 0 || unfinished) {
      throw redirect({ href: `/onboarding${carried}`, replace: true })
    }
    const program = pickProgram(programs.items, (await preferences)?.active_program_id)
    throw redirect({ href: `/p/${program!.id}${carried}`, replace: true })
  },
})
