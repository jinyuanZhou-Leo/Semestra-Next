import {
  academicsProgramGetOptions,
  academicsProgramListOptions,
  academicsTermListOptions,
} from '@semestra/api-client/react-query'
import { Outlet, createFileRoute } from '@tanstack/react-router'
import { Suspense, useEffect } from 'react'
import { preload, preloadable, preloadableNamed } from '@/app/extensions'
import { navOptions } from '@/app/host/nav-options'
import { isPhone, usePhone } from '@/app/mobile/phone'
import { usePreferences, useUpdatePreferences } from '@/app/preferences'
import { loadRegistry } from '@/app/load-registry'
import { CourseView, ProgramView, TermView } from '@/modules/academics/scope-views'
import { useLeaveDeletedScope } from '@/modules/academics/leave-deleted'

// Phones get their own shell and pages (M17), desktops theirs; each loads only on its device.
const MobileShell = preloadable(() => import('@/app/mobile/MobileShell'))
const AppShell = preloadableNamed(() => import('@/modules/academics/shell/AppShell'), 'AppShell')

/** Everything inside a Program: the navigation shell (M02 §5.1), or the phone shell (M17). */
export const Route = createFileRoute('/_authed/p/$programId')({
  // The shell and every page start from the Program, its terms and its sidebar (the Program
  // switcher and the current term's courses); fetch them with the page's code instead of after
  // the first render. Not awaited: the shell shows its own loading state and errors. Only when
  // not cached: the loader runs on every navigation and hover, and the shell, which stays
  // mounted, is kept fresh by realtime events.
  loader: async ({ context: { queryClient }, params: { programId }, location }) => {
    const path = { program_id: programId }
    const ignore = () => undefined
    queryClient.ensureQueryData(academicsProgramGetOptions({ path })).catch(ignore)
    queryClient.ensureQueryData(academicsProgramListOptions()).catch(ignore)
    queryClient.ensureQueryData(academicsTermListOptions({ path })).catch(ignore)
    queryClient.ensureQueryData(navOptions('program')).catch(ignore)
    queryClient.ensureQueryData(navOptions('term')).catch(ignore)
    const { fromTerm } = location.search as { fromTerm?: unknown }
    // Imported here, not at the top: its date code (date-fns) is not for the sign-in page, which
    // loads this file's loader (`loginBudget` in vite.config.ts).
    import('@/modules/academics/viewing-term')
      .then(({ prefetchViewedTermCourses }) =>
        prefetchViewedTermCourses(
          queryClient,
          programId,
          location.pathname,
          typeof fromTerm === 'string' ? fromTerm : undefined,
        ),
      )
      .catch(ignore)
    if (isPhone()) return preload(MobileShell)
    // The desktop shell's content renders inside the assistant's dock.
    const { installedModules } = await loadRegistry()
    return Promise.all([
      preload(AppShell),
      // The pages inside it (the child routes render these).
      preload(ProgramView),
      preload(TermView),
      preload(CourseView),
      preload(installedModules(queryClient).find((m) => m.assistant)?.assistant?.Dock),
    ])
  },
  component: ProgramLayout,
})

function ProgramLayout() {
  const { programId } = Route.useParams()
  const active = usePreferences().data?.active_program_id
  const loaded = active !== undefined
  const update = useUpdatePreferences()
  const phone = usePhone()
  // A Program, term or course deleted elsewhere (another tab, Sem) does not strand the page.
  useLeaveDeletedScope()
  // Remember the Program last opened, so `/` returns to it (M11 `active_program_id`).
  useEffect(() => {
    if (loaded && active !== programId) update({ active_program_id: programId })
  }, [loaded, active, programId, update])
  // The phone shell shows the open page itself, without the desktop route components.
  // The loader loads the shell of this device only. Across the breakpoint (a window resized, a
  // phone turned) the other one loads here and the page is blank until it has: rare, and a shell
  // is never shown half-built.
  return (
    <Suspense fallback={null}>
      {phone ? (
        <MobileShell programId={programId} />
      ) : (
        <AppShell programId={programId}>
          <Outlet />
        </AppShell>
      )}
    </Suspense>
  )
}
