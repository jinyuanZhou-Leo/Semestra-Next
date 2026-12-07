/**
 * Marks the document while a FullCalendar is on the page (`data-fullcalendar` on <html>), for the
 * `user-select` rule in `calendar.css`. That stylesheet stays loaded after the calendar page is
 * left, so a rule there must say itself when it applies. A ref callback on the calendar's frame:
 * set when it mounts, removed when it unmounts.
 */
export function markFullCalendar(frame: HTMLElement | null) {
  if (!frame) return
  const root = frame.ownerDocument.documentElement
  root.toggleAttribute('data-fullcalendar', true)
  return () => root.removeAttribute('data-fullcalendar')
}
