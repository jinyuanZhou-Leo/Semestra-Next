import type { DesktopTrayItem } from '@semestra/desktop-bridge'
import { useEffect } from 'react'
import { useCalendarSources } from '@/app/registry'
import { desktopApp } from '@/lib/desktop'
import { timeParts } from '@/modules/schedule/labels'
import { dueLabel } from '@/modules/tasks/due'
import { taskHref } from '@/modules/tasks/linked'
import { m } from '@/paraglide/messages'
import { useDesktopState } from '../state'
import { nextLabel, nextWhen, occurrenceTitle, useAgenda } from './agenda'

/** Tasks in the menu: it does not scroll everywhere. */
const TASKS = 5

/** The address of the panel's page; the Program is the third part, as in the other windows'. */
const panelHref = (programId: string) => `/window/today/panel/${programId}`

/** Gives the app what is at its icon in the menu bar or tray, for the Program on screen (M19 §6). */
export function DesktopTray({ programId }: { programId: string }) {
  const state = useDesktopState()
  // Without a Program on screen there is nothing to show at the icon.
  useEffect(() => () => void desktopApp()?.setTray?.(null), [])
  if (!state?.tray || state.settings.trayIcon === false) return null
  return state.tray === 'menu' ? (
    <WithMenu key={programId} programId={programId} />
  ) : (
    <Send programId={programId} menu={[]} />
  )
}

function Send({ programId, menu }: { programId: string; menu: DesktopTrayItem[][] }) {
  // As text, to send only what changed.
  const tray = JSON.stringify({ panel: panelHref(programId), menu })
  useEffect(() => void desktopApp()?.setTray?.(JSON.parse(tray)), [tray])
  return null
}

function WithMenu({ programId }: { programId: string }) {
  const { agenda } = useAgenda(programId)
  const sources = useCalendarSources()
  if (!agenda) return <Send programId={programId} menu={[]} />
  const { next, later, tasks, taskCount, timezone, today, now } = agenda
  const classes = [...(next ? [next] : []), ...later].map((o): DesktopTrayItem => {
    const open = sources.find((source) => source.source === o.source)?.open
    let url: string | undefined
    if (open && open.available?.(o) !== false) open.run(o, (to) => (url = to), { programId })
    const start = o.all_day ? m.schedule_all_day() : timeParts(o, timezone)[0]
    const what = [occurrenceTitle(o), o.location].filter(Boolean).join(' · ')
    return { label: `${start}  ${what}`, url: url ?? `/p/${programId}/today` }
  })
  const when = next && nextWhen(next, agenda)
  const heading = next
    ? [nextLabel(next, now), when].filter(Boolean).join(' · ')
    : m.schedule_next_none()
  const due = tasks.slice(0, TASKS).map((task): DesktopTrayItem => ({
    label: `${task.title} · ${dueLabel(task, today)}`,
    url: taskHref(task),
  }))
  if (taskCount > due.length)
    due.push({
      label: m.desktop_today_more_tasks({ count: taskCount - due.length }),
      url: `/p/${programId}/tasks`,
    })
  return (
    <Send
      programId={programId}
      menu={[
        [{ label: heading }, ...classes],
        [{ label: tasks.length > 0 ? m.tasks_name() : m.mobile_today_no_tasks() }, ...due],
      ]}
    />
  )
}
