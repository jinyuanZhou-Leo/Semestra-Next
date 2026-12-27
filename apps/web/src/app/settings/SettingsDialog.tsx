import { useQueryClient } from '@tanstack/react-query'
import { useRouterState } from '@tanstack/react-router'
import { Suspense, useEffect, useEffectEvent } from 'react'
import { m } from '@/paraglide/messages'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/dialog'
import { Spinner } from '@/ui/spinner'
import { desktopApp } from '@/lib/desktop'
import { whenSettled } from '@/lib/when-settled'
import { isPhone } from '@/app/device'
import { OnDemand } from '@/components/OnDemand'
import { useHostAction } from '../commands'
import { type Scope, type SettingsLevel, preload, preloadable } from '../extensions'
import { useAllSettingsSections, useModules } from '../registry'
import { buildNavigation, resolveGroup } from './groups'
import { loadSections } from './prefetch'
import {
  type PageScope,
  type SettingsTarget,
  setSettingsPrefetcher,
  useSettingsDialog,
} from './use-settings-dialog'

// The groups and their forms are not part of the first load: they load once the page has
// settled (see `whenSettled`), or when settings open before that.
const SettingsBody = preloadable<{ target: SettingsTarget; page: PageScope }>(() =>
  import('./SettingsBody').then((mod) => ({ default: mod.SettingsBody })),
)

const LEVELS: readonly SettingsLevel[] = ['account', 'program', 'term', 'course']

/**
 * The scope `target` opens on, from its own id and the page's (what the dialog resolves once it
 * opens, minus the cases that need a request: a course of another Program, say).
 */
function scopeOf(target: SettingsTarget, page: PageScope): Scope | undefined {
  const programId = target.level === 'program' ? (target.scope ?? page.programId) : page.programId
  if (!programId) return undefined
  const termId = target.level === 'term' ? (target.scope ?? page.termId) : page.termId
  const courseId = target.level === 'course' ? (target.scope ?? page.courseId) : page.courseId
  if (target.level === 'program') return { kind: 'program', programId }
  if (target.level === 'term') return termId ? { kind: 'term', programId, termId } : undefined
  if (target.level === 'course')
    return courseId ? { kind: 'course', programId, courseId } : undefined
  // Account sections read nothing of the page; its scope is what the dialog passes them too.
  if (courseId) return { kind: 'course', programId, courseId }
  if (termId) return { kind: 'term', programId, termId }
  return { kind: 'program', programId }
}

/**
 * Settings as a dialog (M11 §5.2), shaped like shadcn's "sidebar in a dialog": every category in
 * one sidebar on the left, the sections of the chosen group on the right. Account, Program, term
 * and course settings share it; `?settings=` names the level and `&scope=` its Program, term or
 * course, which otherwise comes from the page.
 */
export function SettingsDialog() {
  return desktopApp() ? <SettingsWindowOpener /> : <SettingsInDialog />
}

/** In the desktop app, a link with `?settings=` opens the settings' window over the same page. */
function SettingsWindowOpener() {
  const { target, open, close } = useSettingsDialog()
  useHostAction('settings.plugins', () => open({ level: 'account', group: 'plugins' }))
  const linked = target !== undefined
  const show = useEffectEvent(() => {
    if (!target) return
    open(target)
    close()
  })
  useEffect(() => {
    if (linked) show()
  }, [linked])
  return null
}

function SettingsInDialog() {
  const { target, open, close } = useSettingsDialog()
  // The dialog sits above the pages, so the page's scope comes from the deepest match.
  const params = useRouterState({
    select: (state) => state.matches.at(-1)?.params ?? {},
  }) as PageScope

  // "Manage plugins" in the command palette opens the plugin group of the account settings.
  useHostAction('settings.plugins', () => open({ level: 'account', group: 'plugins' }))

  // Once the page has settled: the dialog itself, and the group each level opens on, so the first
  // opening shows its forms at once instead of an empty pane that then fills in. A phone opens
  // settings only at the account level (M17: "More" and the sync section), so only that one.
  const modules = useModules()
  const sections = useAllSettingsSections()
  const preloadSettings = useEffectEvent(() => {
    void preload(SettingsBody)
    for (const level of isPhone() ? (['account'] as const) : LEVELS) {
      for (const section of buildNavigation(sections, level)[0]?.sections ?? []) {
        void preload(section.component)
      }
    }
  })
  useEffect(() => whenSettled(preloadSettings), [])

  // Opening settings, or hovering an entry point, starts the group it opens on: its data comes
  // with the click instead of after the dialog has mounted.
  const queryClient = useQueryClient()
  useEffect(
    () =>
      setSettingsPrefetcher((next) => {
        const groups = buildNavigation(sections, next.level)
        const group = resolveGroup(groups, next.group, next.section)
        const scope = scopeOf(next, params)
        if (!group || (next.level !== 'account' && !scope)) return
        void loadSections(group.sections, scope, queryClient, modules)
      }),
    [modules, sections, params, queryClient],
  )

  return (
    <Dialog open={target !== undefined} onOpenChange={(next) => !next && close()}>
      {target ? (
        <DialogContent
          // Focus the entry being shown, not the first one of the sidebar; while it is still
          // loading, the dialog itself (no focus ring on an entry that is not the current one).
          initialFocus={() =>
            document.querySelector<HTMLElement>('[data-settings-nav-item][aria-current="page"]') ??
            document.querySelector<HTMLElement>('[data-slot="dialog-content"]') ??
            true
          }
          // The close button's middle on the line of the pane's title (`SettingsBody`, h-24).
          className="gap-0 overflow-hidden p-0 *:data-[slot=dialog-close]:top-8 h-[min(46rem,calc(100svh-2rem))] md:w-[72rem] md:max-w-[calc(100%-2rem)]"
          showCloseButton
        >
          <DialogTitle className="sr-only">{m.settings_title()}</DialogTitle>
          <DialogDescription className="sr-only">
            {m.settings_dialog_description()}
          </DialogDescription>
          {/* Its code failing to load (offline) closes the dialog and says so, not the page. */}
          <OnDemand open onFailed={close}>
            <Suspense
              fallback={
                <div className="flex flex-1 items-center justify-center">
                  <Spinner />
                </div>
              }
            >
              <SettingsBody target={target} page={params} />
            </Suspense>
          </OnDemand>
        </DialogContent>
      ) : null}
    </Dialog>
  )
}
