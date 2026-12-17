import { Link, Navigate, useLocation, useMatch } from '@tanstack/react-router'
import { Ellipsis, MessageCircle, MonitorSmartphone } from 'lucide-react'
import { useEffect, useState, useSyncExternalStore } from 'react'
import {
  type AssistantContribution,
  type MobileTabContribution,
  type Scope,
  preload,
} from '@/app/extensions'
import { PluginBoundary } from '@/app/host/PluginBoundary'
import { usePreferences } from '@/app/preferences'
import { useInstalledPluginsReady, useModules, usePageStatuses } from '@/app/registry'
import { cn } from '@/lib/utils'
import { whenSettled } from '@/lib/when-settled'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/ui/empty'
import { MobileCourse } from './MobileCourse'
import { MoreDrawer } from './MoreDrawer'
import { onPhone } from '../device'

/**
 * What the phone shows at the Program's addresses (`/p/<program>/<id>`): the pages with a phone
 * version and the modules' `mobileTabs`; the tabs among them by their order.
 */
function usePhoneScreens(scope: Scope): {
  screens: MobileTabContribution[]
  tabs: MobileTabContribution[]
  settled: boolean
} {
  const statuses = usePageStatuses(scope)
  // Until the installed plugins and every page's availability are known, a tab may still come.
  const settled =
    useInstalledPluginsReady() && statuses.every((entry) => entry.status !== 'pending')
  const pages = statuses
    .filter((entry) => entry.status === 'available' && onPhone(entry.page, scope))
    .map(({ page }) => ({
      id: page.id,
      order: page.mobile?.tab?.order ?? Infinity,
      title: page.title,
      icon: page.icon,
      component: page.mobile!.component,
      tab: !!page.mobile?.tab,
    }))
  const own = useModules()
    .flatMap((module) => module.mobileTabs ?? [])
    .map((tab) => ({ ...tab, tab: true }))
  const screens = [...pages, ...own]
  const tabs = screens.filter((screen) => screen.tab).sort((a, b) => a.order - b.order)
  return { screens, tabs, settled }
}

// `/p/<program>/<id>`, one level under the Program.
const PROGRAM_CHILD = /^\/p\/[^/]+\/([^/]+)\/?$/

const NO_PAGE: AssistantContribution['page'] = { subscribe: () => () => {}, sessionId: () => null }

/**
 * The signed-in app on a phone (M17): one page at a time over a tab bar. Only Program and course
 * pages with a phone version (`PageContribution.mobile`) and the assistant
 * (`AssistantContribution.mobile`) are shown; every other address asks for a computer. The
 * desktop shell and pages are not loaded.
 */
export default function MobileShell({ programId }: { programId: string }) {
  const scope: Scope = { kind: 'program', programId }
  const { screens, tabs, settled } = usePhoneScreens(scope)
  // A page's address, or one with a route of its own on the desktop (`mobileTabs`).
  const pageId = useLocation({ select: (location) => PROGRAM_CHILD.exec(location.pathname)?.[1] })
  const atProgram = useMatch({ from: '/_authed/p/$programId/', shouldThrow: false })
  const coursePage = useMatch({
    from: '/_authed/p/$programId/c/$courseId/$page',
    shouldThrow: false,
  })
  const courseIndex = useMatch({ from: '/_authed/p/$programId/c/$courseId/', shouldThrow: false })
  const courseId = (coursePage ?? courseIndex)?.params.courseId
  const assistantMatch = useMatch({
    from: '/_authed/p/$programId/assistant/{-$sessionId}',
    shouldThrow: false,
  })
  const assistant = useModules().find((module) => module.assistant?.mobile)?.assistant
  const Assistant = assistant?.mobile
  // Opening Sem from the tab bar does not wait for its code.
  useEffect(() => (Assistant ? whenSettled(() => void preload(Assistant)) : undefined), [Assistant])
  // The Sem tab goes back to the conversation last open, like the other tabs keep their place.
  const semPage = assistant?.page ?? NO_PAGE
  const lastSession = useSyncExternalStore(semPage.subscribe, semPage.sessionId) ?? undefined
  const preferences = usePreferences()
  const startPage = preferences.data?.start_page
  // Where the Program's address leads waits for the start page and every tab.
  const ready = settled && !preferences.isPending
  const home = tabs[0]
  const page = screens.find((candidate) => candidate.id === pageId)
  // The Program's address (where `/` and the installed app start) opens the start page the user
  // chose when the phone has it (M11 `start_page`), else the first tab.
  if (atProgram && ready && startPage === 'assistant' && Assistant) {
    return (
      <Navigate
        to="/p/$programId/assistant/{-$sessionId}"
        params={{ programId }}
        search={true}
        replace
      />
    )
  }
  const start = tabs.find((tab) => tab.id === startPage) ?? home
  if (atProgram && ready && start) {
    // The search goes along: a notification's `?import=` is read on the start page.
    return (
      <Navigate
        to="/p/$programId/$page"
        params={{ programId, page: start.id }}
        search={true}
        replace
      />
    )
  }
  const Page = page?.component
  // Inside a course the courses tab stays selected: it is where the course was opened from.
  const coursesTab = tabs.find((tab) => tab.courses)
  const activeId = courseId ? coursesTab?.id : page?.id
  return (
    <div className="flex h-dvh flex-col bg-background">
      <main className="flex min-h-0 flex-1 flex-col">
        {courseId ? (
          <MobileCourse
            key={`${programId}:${courseId}`}
            programId={programId}
            courseId={courseId}
            pageId={coursePage?.params.page}
            back={coursesTab}
            home={home}
          />
        ) : Page ? (
          <PluginBoundary key={`${programId}:${page.id}`}>
            <Page scope={scope} />
          </PluginBoundary>
        ) : Assistant && assistantMatch ? (
          <PluginBoundary key={`${programId}:assistant`}>
            <Assistant programId={programId} sessionId={assistantMatch.params.sessionId ?? null} />
          </PluginBoundary>
        ) : (
          <DesktopOnly programId={programId} home={home} />
        )}
      </main>
      <TabBar
        programId={programId}
        tabs={tabs}
        activeId={activeId}
        assistant={Assistant ? { active: !!assistantMatch, sessionId: lastSession } : null}
      />
    </div>
  )
}

export function DesktopOnly({
  programId,
  home,
}: {
  programId: string
  home: MobileTabContribution | undefined
}) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <MonitorSmartphone aria-hidden />
        </EmptyMedia>
        <EmptyTitle>{m.mobile_desktop_only_title()}</EmptyTitle>
        <EmptyDescription>{m.mobile_desktop_only_description()}</EmptyDescription>
      </EmptyHeader>
      {home ? (
        <EmptyContent>
          <Button
            nativeButton={false}
            render={<Link to="/p/$programId/$page" params={{ programId, page: home.id }} replace />}
          >
            {m.mobile_desktop_only_action({ page: home.title() })}
          </Button>
        </EmptyContent>
      ) : null}
    </Empty>
  )
}

const TAB = 'flex flex-col items-center gap-0.5 pt-2 text-[11px] font-medium text-muted-foreground'

function TabBar({
  programId,
  tabs,
  activeId,
  assistant,
}: {
  programId: string
  tabs: MobileTabContribution[]
  activeId: string | undefined
  assistant: { active: boolean; sessionId: string | undefined } | null
}) {
  const [more, setMore] = useState(false)
  return (
    <nav
      aria-label={m.mobile_tabs_label()}
      className="grid shrink-0 auto-cols-fr grid-flow-col border-t bg-background pb-[max(env(safe-area-inset-bottom),0.5rem)]"
    >
      {tabs.map((tab) => {
        const active = tab.id === activeId
        const Icon = tab.icon
        return (
          <Link
            key={tab.id}
            to="/p/$programId/$page"
            params={{ programId, page: tab.id }}
            aria-current={active ? 'page' : undefined}
            className={cn(TAB, active && 'text-primary')}
          >
            <Icon aria-hidden className="size-6" strokeWidth={active ? 2.25 : 1.75} />
            {tab.title()}
          </Link>
        )
      })}
      {assistant ? (
        <Link
          to="/p/$programId/assistant/{-$sessionId}"
          params={{ programId, sessionId: assistant.sessionId }}
          aria-current={assistant.active ? 'page' : undefined}
          className={cn(TAB, assistant.active && 'text-primary')}
        >
          <MessageCircle
            aria-hidden
            className="size-6"
            strokeWidth={assistant.active ? 2.25 : 1.75}
          />
          {m.assistant_name()}
        </Link>
      ) : null}
      <button type="button" className={TAB} onClick={() => setMore(true)}>
        <Ellipsis aria-hidden className="size-6" strokeWidth={1.75} />
        {m.mobile_more()}
      </button>
      <MoreDrawer programId={programId} open={more} onOpenChange={setMore} />
    </nav>
  )
}
