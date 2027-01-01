import {
  pluginsCatalogListOptions,
  settingsPreferenceGetOptions,
} from '@semestra/api-client/react-query'
import { Outlet, createFileRoute, useLocation } from '@tanstack/react-router'
import { CommandCenter } from '@/app/commands'
import { PREFERENCES_STALE, PreferencesSync, applyFormatPreferences } from '@/app/preferences'
import { useRealtime } from '@/app/realtime'
import { loadKeptQueries } from '@/app/kept-queries'
import { loadRegistry } from '@/app/load-registry'
import { Overlays } from '@/app/host/Overlays'
import { InstalledPluginsProvider, useOverlays } from '@/app/registry'
import { SettingsDialog } from '@/app/settings/SettingsDialog'
import { prefetchUiPrefs } from '@/app/ui-pref'
import { aiStatusOptions } from '@/hooks/use-ai-status'
import { hasOwnWindow } from '@/lib/desktop'
import { requireSignIn } from '@/modules/auth/redirect'
import { useAuth } from '@/modules/auth/useAuth'

/** Everything below requires a signed-in user; others are sent to /login?redirect=… */
export const Route = createFileRoute('/_authed')({
  // The session check waits in the loader, not here: every `beforeLoad` runs before any loader
  // or route code starts, so waiting here put the pages' code and data a round trip behind it.
  // A signed-out user's requests fail, and the loader sends them to sign in.
  beforeLoad: ({ context, preload }) => {
    // What was shown last time (`keptQueries`): the reads below wait for it to load, not for the
    // server, when they have a kept copy.
    void loadKeptQueries()
    // The module registry: the pages below and this layout wait for it in their loaders.
    const registry = loadRegistry()
    // Not awaited: pages that read UI state wait for it themselves (see `useUiPref`). Not on a
    // link preload (hover), which would read it again for every link.
    if (!preload) {
      registry
        .then(({ uiPrefPrefixes }) => prefetchUiPrefs(context.queryClient, uiPrefPrefixes()))
        .catch(() => undefined)
    }
    // Only when not cached, as this runs on every navigation and hover; the layout reading
    // them stays mounted and is kept fresh by realtime events.
    // Which plugins are installed decides the pages, cards and commands shown (M10).
    context.queryClient.ensureQueryData(pluginsCatalogListOptions()).catch(() => undefined)
    // Theme, language and formats; the signed-in layout reads them (`usePreferences`).
    context.queryClient
      .ensureQueryData({ ...settingsPreferenceGetOptions(), staleTime: PREFERENCES_STALE })
      .catch(() => undefined)
    // Whether AI is set up decides what Sem and the AI buttons show; knowing it before they
    // open keeps them from showing one state and then the other.
    context.queryClient.ensureQueryData(aiStatusOptions()).catch(() => undefined)
  },
  loader: async ({ context, location }) => {
    await Promise.all([
      requireSignIn(context.queryClient, location.href),
      loadRegistry(),
      applyFormatPreferences(context.queryClient),
    ])
  },
  component: AuthedLayout,
})

function AuthedLayout() {
  useRealtime(useAuth().user?.id)
  // The desktop app's windows of a page of their own: the palette and the settings are elsewhere.
  const alone = useLocation({ select: (location) => hasOwnWindow(location.pathname) })
  return (
    <InstalledPluginsProvider>
      <PreferencesSync />
      <Outlet />
      {alone ? null : (
        <>
          <CommandCenter />
          <SettingsDialog />
        </>
      )}
      <ModuleOverlays />
    </InstalledPluginsProvider>
  )
}

function ModuleOverlays() {
  return <Overlays components={useOverlays()} />
}
