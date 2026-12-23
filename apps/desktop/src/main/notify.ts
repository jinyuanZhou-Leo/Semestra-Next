import type { DesktopNotification } from '@semestra/desktop-bridge'
import { Notification } from 'electron'

/** Kept while on screen: a collected one no longer hears its click. */
const shown = new Map<string, Notification>()

/** Shows a system notification; false when the system refused it, as far as it says. */
export function notify(
  { title, body, tag }: DesktopNotification,
  onClick: () => void,
): Promise<boolean> {
  if (!Notification.isSupported()) return Promise.resolve(false)
  shown.get(tag)?.close()
  const notification = new Notification({ title, body })
  shown.set(tag, notification)
  const forget = () => {
    if (shown.get(tag) === notification) shown.delete(tag)
  }
  notification.on('click', () => {
    forget()
    onClick()
  })
  return new Promise((resolve) => {
    notification.on('show', () => resolve(true))
    notification.on('failed', (_event, error) => {
      console.error('notification', error)
      forget()
      resolve(false)
    })
    setTimeout(() => resolve(false), 5000) // no notification service, on some Linux desktops
    notification.show()
  })
}
