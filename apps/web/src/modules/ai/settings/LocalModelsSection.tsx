import { useState } from 'react'
import { preload } from '@/app/extensions'
import { SettingRow, SettingsGroup } from '@/app/settings'
import { OnDemand } from '@/components/OnDemand'
import { desktopApp } from '@/lib/desktop'
import { formatBytes } from '@/lib/format'
import { LocalAiRow } from '@/modules/desktop/settings/LocalAiRow'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { useLocalModels } from '../queries'
import { LocalModelsDialog } from './on-demand'

/**
 * Account settings → AI → local models (M06 §7): in the desktop app the switch for running them on
 * this computer, and what has been downloaded. Renders nothing on servers that run none.
 */
export function LocalModelsSection() {
  const local = useLocalModels().data?.local ?? []
  const [open, setOpen] = useState(false)
  // Mounted at the first opening, then kept for its closing animation.
  const [wanted, setWanted] = useState(false)
  const app = desktopApp() !== undefined
  if (!app && !local.length) return null

  const sizes = local.flatMap((entry) => entry.downloaded.map((model) => entry.sizes?.[model] ?? 0))
  const load = () => void preload(LocalModelsDialog)
  return (
    <SettingsGroup>
      {app ? <LocalAiRow /> : null}
      {local.length ? (
        <SettingRow
          searchId="downloaded"
          label={m.ai_local_models_downloaded()}
          description={
            sizes.length
              ? m.ai_local_models_total({
                  count: sizes.length,
                  size: formatBytes(sizes.reduce((sum, size) => sum + size, 0)),
                })
              : m.ai_local_models_none()
          }
        >
          <Button
            variant="outline"
            size="sm"
            onPointerEnter={load}
            onFocus={load}
            onClick={() => {
              setWanted(true)
              setOpen(true)
            }}
          >
            {m.ai_local_models_manage()}
          </Button>
          {wanted ? (
            <OnDemand open={open} onFailed={() => setOpen(false)}>
              <LocalModelsDialog open={open} onOpenChange={setOpen} />
            </OnDemand>
          ) : null}
        </SettingRow>
      ) : null}
    </SettingsGroup>
  )
}
