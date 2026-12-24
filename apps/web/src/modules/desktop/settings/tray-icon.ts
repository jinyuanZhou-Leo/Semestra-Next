import { isApple } from '@/app/hotkeys'
import { m } from '@/paraglide/messages'

// The switch for the app's icon, in the words of each system.

export const trayIconLabel = () => (isApple() ? m.desktop_menu_bar_icon() : m.desktop_tray_icon())

export const trayIconDescription = () =>
  isApple() ? m.desktop_menu_bar_icon_description() : m.desktop_tray_icon_description()
