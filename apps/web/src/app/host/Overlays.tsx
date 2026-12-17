import type { ComponentType } from 'react'
import { PluginBoundary } from './PluginBoundary'

/**
 * The modules' components of the whole signed-in app (`overlays`), each in a boundary of its own:
 * nothing above them catches what they throw, so without one a failure (a dialog's code that could
 * not be loaded, say "What's new" on the first visit after an update) would put the whole app on
 * the route's error page. A failed one shows nothing until the app is opened again; one that did
 * not show what it had to (an announcement) shows it then.
 */
export function Overlays({ components }: { components: readonly ComponentType[] }) {
  return components.map((Overlay, index) => (
    <PluginBoundary key={index} silent>
      <Overlay />
    </PluginBoundary>
  ))
}
