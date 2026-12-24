import { academicsProgramListOptions } from '@semestra/api-client/react-query'
import { createFileRoute, redirect } from '@tanstack/react-router'
import { preloadExtensions } from '@/app/extensions'
import { serverQueryData } from '@/app/kept-queries'
import { loadRegistry } from '@/app/load-registry'
import { Onboarding } from '@/modules/academics/onboarding/Onboarding'
import { dropProgress, loadProgress, readFirstRun } from '@/modules/academics/onboarding/progress'
import { requireSignIn } from '@/modules/auth/redirect'
import { ONBOARDING_STEPS, PROGRAM_SETUP_FIELDS } from '@/modules/academics/types'

export const Route = createFileRoute('/_authed/onboarding')({
  beforeLoad: async ({ context, location }) => {
    await requireSignIn(context.queryClient, location.href)
    // The server's: a Program kept from the last visit may be gone (`serverQueryData`).
    const programs = await serverQueryData(context.queryClient, academicsProgramListOptions())
    // Onboarding is for the first Program, until it is finished: here, or by restoring a backup,
    // which ends it when the settings the first step opened for that are closed.
    const firstRun = await readFirstRun(context.queryClient, programs.items)
    if (firstRun.state === 'under-way') return
    if (new URLSearchParams(location.searchStr).has('settings')) return
    if (firstRun.state === 'finished') void dropProgress(context.queryClient)
    throw redirect({ to: '/', replace: true })
  },
  // The steps and Program fields other modules contribute load on demand: here, so that no step
  // has to wait for its code. With them where the first run is, for the screen to open on it.
  loader: async ({ context }) => {
    const { installedModules } = await loadRegistry()
    const modules = installedModules(context.queryClient)
    await Promise.all([
      loadProgress(context.queryClient),
      preloadExtensions(modules, PROGRAM_SETUP_FIELDS),
      preloadExtensions(modules, ONBOARDING_STEPS),
    ])
  },
  component: Onboarding,
})
