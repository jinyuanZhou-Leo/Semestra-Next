import {
  CHANGELOG,
  type DesktopMenu as Menu,
  type DesktopMenuItem,
  SETTINGS,
} from '@semestra/desktop-bridge'
import { useLocation, useRouter } from '@tanstack/react-router'
import { useEffect, useEffectEvent, useSyncExternalStore } from 'react'
import { openCommandPalette, runHostAction, useHasHostAction } from '@/app/commands/bus'
import { useCommandContext } from '@/app/commands/context'
import { useCanNavigate } from '@/app/host/window-bar'
import { isApple } from '@/app/hotkeys'
import { useModules } from '@/app/registry'
import { useSettingsDialog } from '@/app/settings/use-settings-dialog'
import { useTheme } from '@/app/theme'
import { useUiPref } from '@/app/ui-pref'
import { desktopApp } from '@/lib/desktop'
import { docsUrl } from '@/lib/docs'
import { openAddCourses, useAddCourseOptions } from '@/modules/academics/add-courses'
import { openNewTerm } from '@/modules/academics/new-term'
import { useSidebarPages } from '@/modules/academics/shell/sidebar-pages'
import { useViewedTerm } from '@/modules/academics/viewing-term'
import { leaveEditing } from '@/modules/tasks/components/editor-exit'
import { newTaskHref } from '@/modules/tasks/linked'
import { m } from '@/paraglide/messages'
import { getLocale } from '@/paraglide/runtime'
import { IconProgress } from './IconProgress'
import { inDialog } from './in-dialog'
import { OpenedFiles, useOpenedWait } from './OpenedFiles'
import { DesktopTray } from './today/DesktopTray'

/** A command, and what choosing it does; one without is not to be chosen now. */
type Command = Omit<DesktopMenuItem, 'items' | 'enabled'> & {
  run?: () => void
  items?: Command[]
  /** The page stays as it is, with what is being written on it. */
  beside?: boolean
}

const toItem = ({ run, items, beside: _beside, ...item }: Command): DesktopMenuItem => ({
  ...item,
  items: items?.map(toItem),
  enabled: run !== undefined || (items?.length ?? 0) > 0,
})

/**
 * Gives the desktop app its page's commands for the menus (M19 §6), in the interface's language,
 * does the one that was chosen, and tells the app which theme and language its own parts follow.
 */
export function DesktopMenu() {
  const { programId } = useCommandContext()
  const setup = useLocation({ select: ({ pathname }) => pathname.startsWith('/onboarding') })
  useOpenedWait(setup ? m.desktop_opened_in_setup() : null)
  if (!programId) return <MenuBar file={[]} view={[]} go={[]} />
  return (
    <>
      <ProgramMenu programId={programId} />
      <OpenedFiles programId={programId} />
      <DesktopTray programId={programId} />
      <IconProgress programId={programId} />
    </>
  )
}

function ProgramMenu({ programId }: { programId: string }) {
  const router = useRouter()
  const ctx = useCommandContext()
  const pathname = useLocation({ select: (l) => l.pathname })
  const { term } = useViewedTerm(programId, pathname)
  const pages = useSidebarPages(programId, term?.id).shown
  const { sources, importFrom } = useAddCourseOptions(programId, term?.id ?? '')
  const [collapsed, setCollapsed] = useUiPref('layout.sidebar_collapsed', false)
  const hasPrevious = useHasHostAction('course.previous')
  const hasNext = useHasHostAction('course.next')
  const open = (href: string) => router.history.push(href)
  return (
    <MenuBar
      file={[
        [
          {
            id: 'new-task',
            label: m.desktop_menu_new_task(),
            shortcut: 'CmdOrCtrl+N',
            run: () => open(newTaskHref(programId, pathname)),
          },
          {
            id: 'new-course',
            label: m.desktop_menu_new_course(),
            run: term && (() => openAddCourses(programId, term.id)),
          },
          {
            id: 'new-term',
            label: m.desktop_menu_new_term(),
            run: () => openNewTerm(programId),
          },
        ],
        [
          {
            id: 'import',
            label: m.desktop_menu_import(),
            items: term
              ? sources.map((source) => ({
                  id: `import:${source.id}`,
                  label: source.title(),
                  run: () => void importFrom(source),
                }))
              : [],
          },
        ],
      ]}
      view={[
        [
          {
            id: 'sidebar',
            label: collapsed ? m.desktop_menu_show_sidebar() : m.desktop_menu_hide_sidebar(),
            shortcut: 'CmdOrCtrl+B',
            beside: true,
            run: () => setCollapsed(!collapsed),
          },
          ...useAssistantCommand(ctx),
        ],
      ]}
      go={[
        pages.map((entry, index) => ({
          id: `page:${entry.id}`,
          label: entry.page.title(),
          shortcut: index < 9 ? `CmdOrCtrl+${index + 1}` : undefined,
          run: () => open(entry.href),
        })),
        [
          {
            id: 'course-previous',
            label: m.desktop_menu_previous_course(),
            shortcut: 'CmdOrCtrl+Up',
            // In a text field it moves the cursor.
            shortcutShownOnly: true,
            run: hasPrevious ? () => void runHostAction('course.previous') : undefined,
          },
          {
            id: 'course-next',
            label: m.desktop_menu_next_course(),
            shortcut: 'CmdOrCtrl+Down',
            shortcutShownOnly: true,
            run: hasNext ? () => void runHostAction('course.next') : undefined,
          },
        ],
      ]}
    />
  )
}

const NO_PANEL = { subscribe: () => () => undefined, isOpen: () => false }

function useAssistantCommand(ctx: ReturnType<typeof useCommandContext>): Command[] {
  const assistant = useModules().find((module) => module.assistant)?.assistant
  const { subscribe, isOpen } = assistant?.panel ?? NO_PANEL
  const open = useSyncExternalStore(subscribe, isOpen)
  if (!assistant) return []
  return [
    {
      id: 'assistant',
      label: open ? m.desktop_menu_hide_assistant() : m.desktop_menu_show_assistant(),
      shortcut: 'CmdOrCtrl+J',
      beside: true,
      run: () => assistant.open(ctx),
    },
  ]
}

/** The commands every page has around those of the Program on screen. */
function MenuBar({ file, view, go }: Record<'file' | 'view' | 'go', Command[][]>) {
  const settings = useSettingsDialog()
  const can = useCanNavigate()
  const { theme } = useTheme()
  const locale = getLocale()

  const commands = {
    file,
    view,
    go: [
      [
        {
          id: 'back',
          label: m.desktop_menu_back(),
          shortcut: isApple() ? 'Cmd+[' : 'Alt+Left',
          run: can.back ? () => window.history.back() : undefined,
        },
        {
          id: 'forward',
          label: m.desktop_menu_forward(),
          shortcut: isApple() ? 'Cmd+]' : 'Alt+Right',
          run: can.forward ? () => window.history.forward() : undefined,
        },
        {
          id: 'search',
          label: m.desktop_menu_search(),
          shortcut: 'CmdOrCtrl+K',
          beside: true,
          run: () => openCommandPalette(),
        },
      ],
      ...go,
    ],
    help: [
      [
        {
          id: 'help',
          label: m.desktop_menu_help(),
          elsewhere: true,
          run: () => void window.open(docsUrl(), '_blank', 'noopener'),
        },
        {
          id: CHANGELOG,
          label: m.desktop_menu_changelog(),
          elsewhere: true,
          run: () => settings.open({ level: 'account', group: 'about' }),
        },
      ],
    ],
  } satisfies Record<keyof Menu, Command[][]>

  // As text, to send only what changed.
  const menu = JSON.stringify(
    Object.fromEntries(
      Object.entries(commands).map(([name, groups]) => [
        name,
        groups.map((group) => group.map(toItem)),
      ]),
    ),
  )
  useEffect(() => void desktopApp()?.setMenu(JSON.parse(menu) as Menu), [menu])
  // On a page without them, a missing one say, the app has none to offer.
  useEffect(() => () => void desktopApp()?.setMenu(null), [])
  useEffect(() => void desktopApp()?.setAppearance({ theme, locale }), [theme, locale])

  const onCommand = useEffectEvent((id: string) => {
    if (id === SETTINGS) return settings.open({ level: 'account' })
    const chosen = Object.values(commands)
      .flat(2)
      .flatMap((item: Command) => [item, ...(item.items ?? [])])
      .find((item) => item.id === id)
    if (!chosen?.run) return
    if (!chosen.elsewhere) {
      if (inDialog()) return
      if (!chosen.beside) leaveEditing()
    }
    chosen.run()
  })
  useEffect(() => desktopApp()?.onCommand((id) => onCommand(id)), [])
  return null
}
