import {
  academicsProgramGetOptions,
  academicsProgramListOptions,
  academicsTermListOptions,
  pluginsCatalogListOptions,
} from '@semestra/api-client/react-query'
import { Outlet, createFileRoute } from '@tanstack/react-router'
import { Suspense, useEffect } from 'react'
import { preload, preloadable, preloadableNamed } from '@/app/extensions'
import { navOptions } from '@/app/host/nav-options'
import { localQueryData } from '@/app/kept-queries'
import { isPhone, usePhone } from '@/app/device'
import { usePreferences, useUpdatePreferences } from '@/app/preferences'
import { loadRegistry } from '@/app/load-registry'
import { reloadOnceIfMissing } from '@/app/reload-once'
import { CourseView, ProgramView, TermView } from '@/modules/academics/scope-views'
import { useLeaveDeletedScope } from '@/modules/academics/leave-deleted'

// Phones get their own shell and pages (M17), desktops theirs; each loads only on its device.
const MobileShell = preloadable(() => import('@/app/mobile/MobileShell'))
const AppShell = preloadableNamed(() => import('@/modules/academics/shell/AppShell'), 'AppShell')

/** Everything inside a Program: the navigation shell (M02 §5.1), or the phone shell (M17). */
export const Route = createFileRoute('/_authed/p/$programId')({
  // The shell and every page start from the Program, its terms and its sidebar (the Program
  // switcher, and the pages and courses of the term it shows); fetch them with the page's code
  // instead of after the first render. Only when not cached: the loader runs on every navigation
  // and hover, and the shell, which stays mounted, is kept fresh by realtime events. The desktop
  // shell waits for what this browser kept of them from the last visit (IndexedDB, never the
  // server: a first visit shows the shell's own loading state), so a page opened again shows its
  // sidebar whole at once instead of in steps. IndexedDB that is slow or never answers (Safari)
  // holds this up for `STORAGE_WAIT_MS` at most (`kept-store.ts`).
  loader: async ({ context: { queryClient }, params: { programId }, location }) => {
    const path = { program_id: programId }
    const { fromTerm } = location.search as { fromTerm?: unknown }
    const registry = loadRegistry()
    const shell = Promise.all([
      localQueryData(queryClient, academicsProgramGetOptions({ path })),
      localQueryData(queryClient, academicsProgramListOptions()),
      localQueryData(queryClient, academicsTermListOptions({ path })),
      localQueryData(queryClient, navOptions('program')),
      localQueryData(queryClient, navOptions('term')),
      // Imported here, not at the top: its date code (date-fns) is not for the sign-in page,
      // which loads this file's loader (`loginBudget` in vite.config.ts). It cannot fail the
      // route: a chunk missing after a deploy reloads the page once (as `loadRegistry` does),
      // otherwise the sidebar shows its own loading state.
      import('@/modules/academics/viewing-term').then(
        ({ prefetchSidebarTerm }) =>
          prefetchSidebarTerm(queryClient, programId, {
            pathname: location.pathname,
            fromTerm: typeof fromTerm === 'string' ? fromTerm : undefined,
            pages: isPhone()
              ? undefined
              : async (scope) => {
                  // Which plugins are installed decides which pages there are.
                  const [{ availabilityQueries, installedModules }] = await Promise.all([
                    registry,
                    localQueryData(queryClient, pluginsCatalogListOptions()),
                  ])
                  return availabilityQueries(scope, installedModules(queryClient))
                },
          }),
        (error: unknown) => (reloadOnceIfMissing(error) ? new Promise<never>(() => {}) : undefined),
      ),
    ])
    if (isPhone()) return preload(MobileShell)
    // The desktop shell's content renders inside the assistant's dock.
    const { installedModules } = await registry
    await Promise.all([
      shell,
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
