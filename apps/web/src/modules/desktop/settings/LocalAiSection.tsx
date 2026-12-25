import type { LocalAiState } from '@semestra/desktop-bridge'
import { SettingRow, SettingsGroup } from '@/app/settings/rows'
import { desktopApp } from '@/lib/desktop'
import { formatBytes, formatPercent } from '@/lib/format'
import { m } from '@/paraglide/messages'
import { Spinner } from '@/ui/spinner'
import { Switch } from '@/ui/switch'
import { useDesktopState } from '../state'
import { RestartButton } from './RestartButton'

function localAiText(state: LocalAiState): string {
  switch (state.status) {
    case 'unavailable':
      return m.desktop_local_ai_unavailable()
    case 'downloading':
      return m.desktop_local_ai_downloading({ percent: formatPercent(state.progress, 0) })
    case 'failed':
      return m.desktop_local_ai_failed()
    case 'ready':
      return m.desktop_local_ai_ready()
    case 'off':
      return state.bytes
        ? m.desktop_local_ai_offer({ size: formatBytes(state.bytes) })
        : m.desktop_local_ai_description()
    case 'on':
      return m.desktop_local_ai_description()
  }
}

/** The switch for running models on this computer. */
export function LocalAiSection() {
  const localAi = useDesktopState()?.localAi
  if (!localAi) return null
  const { status } = localAi
  return (
    <SettingsGroup>
      <SettingRow
        searchId="use"
        label={m.desktop_local_ai_use()}
        description={localAiText(localAi)}
      >
        {(labelId) => (
          <div className="flex items-center gap-3">
            {status === 'ready' ? <RestartButton /> : null}
            {status === 'downloading' ? <Spinner /> : null}
            <Switch
              aria-labelledby={labelId}
              checked={status === 'on' || status === 'ready' || status === 'downloading'}
              disabled={status === 'unavailable' || status === 'downloading'}
              onCheckedChange={(on) => void desktopApp()?.setLocalAi(on)}
            />
          </div>
        )}
      </SettingRow>
    </SettingsGroup>
  )
}
