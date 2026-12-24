import { useLocation } from '@tanstack/react-router'
import { useWindowTitle } from '@/app/host/window-bar'
import { m } from '@/paraglide/messages'
import { SettingsBody } from './SettingsBody'
import { pageOfWindow, useSettingsDialog } from './use-settings-dialog'

/** The settings in a window of their own (M19 §6): what the dialog shows in a browser. */
export function SettingsWindow() {
  const { target } = useSettingsDialog()
  const page = pageOfWindow(useLocation({ select: (location) => location.searchStr }))
  useWindowTitle(m.settings_title())
  return (
    <div className="h-dvh bg-background text-sm">
      {/* Opened from another page, it shows that page's Program, term and course. */}
      <SettingsBody
        key={Object.values(page).join(' ')}
        target={target ?? { level: 'account' }}
        page={page}
      />
    </div>
  )
}
