import { CircleArrowUp } from 'lucide-react'
import type { StatusItem } from '@/app/extensions'
import { useSettingsDialog } from '@/app/settings/use-settings-dialog'
import { m } from '@/paraglide/messages'
import { useDesktopState } from './state'

/** A new version waits for the user (M19 §5): a restart, or an installer to download. */
export function useUpdateLine(): StatusItem | null {
  const settings = useSettingsDialog()
  const update = useDesktopState()?.update
  if (update?.status !== 'ready' && update?.status !== 'installer') return null
  return {
    icon: CircleArrowUp,
    label: m.desktop_update_line({ version: update.version }),
    hint: update.status === 'ready' ? m.desktop_update_ready() : m.desktop_update_installer(),
    tone: 'accent',
    rank: 'attention',
    onSelect: () =>
      settings.open({ level: 'account', group: 'desktop', section: 'desktop-update' }),
  }
}
