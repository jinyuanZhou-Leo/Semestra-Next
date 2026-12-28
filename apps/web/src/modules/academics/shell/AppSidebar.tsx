import type { Program } from '@semestra/api-client'
import { useLocation } from '@tanstack/react-router'
import {
  ChevronsUpDown,
  GraduationCap,
  Library,
  LogOut,
  MessageCircle,
  PictureInPicture2,
  Plus,
  Search,
  Settings,
} from 'lucide-react'
import { useState, useSyncExternalStore } from 'react'
import { openCommandPalette } from '@/app/commands'
import { useCommandContext } from '@/app/commands/context'
import {
  type AssistantContribution,
  preload,
  preloadableNamed,
  preloadExtensions,
} from '@/app/extensions'
import { formatHotkey } from '@/app/hotkeys'
import { GROUP_LABEL } from '@/app/host/sidebar-classes'
import { StatusBar } from '@/app/host/StatusBar'
import { SidebarWindowBar } from '@/app/host/window-bar'
import { useSetTheme } from '@/app/preferences'
import { useModules } from '@/app/registry'
import { useSettingsDialog } from '@/app/settings/use-settings-dialog'
import { type Theme, useTheme } from '@/app/theme'
import { THEME_OPTIONS } from '@/app/theme-options'
import { HistoryLink } from '@/components/HistoryLink'
import { SignOutDialog } from '@/modules/auth/components/SignOutDialog'
import { useAuth } from '@/modules/auth/useAuth'
import { UserAvatar } from '@/modules/auth/settings/UserAvatar'
import { m } from '@/paraglide/messages'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/ui/dropdown-menu'
import { Kbd } from '@/ui/kbd'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  SidebarSeparator,
  SidebarTrigger,
  useSidebar,
} from '@/ui/sidebar'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/tooltip'
import { programPath } from '../paths'
import { PROGRAM_SETUP_FIELDS } from '../types'
import { usePrograms } from '../queries'
import { SidebarPins } from './SidebarPins'
import { SidebarProgramLinks, SidebarWork } from './SidebarWork'
import { OnDemand } from '@/components/OnDemand'

// Only the Program menu opens it: the form loads with the menu, not with every page.
const CreateProgramDialog = preloadableNamed(
  () => import('../components/CreateProgramDialog'),
  'CreateProgramDialog',
)

const ASSISTANT_PAGE = /\/assistant(\/|$)/

/** The Program at the top: the Programs to switch between, and where a new one is created. */
function ProgramHeader({ programs, current }: { programs: Program[]; current: Program }) {
  const [creating, setCreating] = useState(false)
  // Mounted from the first time it opens, so closing still animates.
  const [created, setCreated] = useState(false)
  const modules = useModules()
  const face = (
    <>
      <div className="flex aspect-square size-8 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
        <GraduationCap aria-hidden className="size-4" />
      </div>
      <div className="grid flex-1 text-left text-sm leading-tight">
        <span className="truncate font-heading font-semibold">{current.name}</span>
        {current.institution ? (
          <span className="truncate text-xs">{current.institution}</span>
        ) : null}
      </div>
    </>
  )
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        {/* Opening the menu starts loading what the new Program form shows from other modules. */}
        <DropdownMenu
          onOpenChange={(open) => {
            if (!open) return
            void preloadExtensions(modules, PROGRAM_SETUP_FIELDS)
            void preload(CreateProgramDialog)
          }}
        >
          <DropdownMenuTrigger
            render={
              <SidebarMenuButton
                size="lg"
                tooltip={current.name}
                className="data-open:bg-sidebar-accent data-open:text-sidebar-accent-foreground"
                aria-label={m.academics_switch_program()}
              />
            }
          >
            {face}
            <ChevronsUpDown aria-hidden className="ml-auto" />
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-64" align="start" side="right" sideOffset={4}>
            <DropdownMenuGroup>
              <DropdownMenuLabel className="text-xs text-muted-foreground">
                {m.academics_programs()}
              </DropdownMenuLabel>
              {programs.map((p) => (
                <DropdownMenuItem
                  key={p.id}
                  render={<HistoryLink href={programPath(p.id)} />}
                  aria-current={p.id === current.id ? 'true' : undefined}
                >
                  <Library aria-hidden />
                  <span className="truncate">{p.name}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={() => {
                setCreated(true)
                setCreating(true)
              }}
            >
              <Plus aria-hidden />
              {m.academics_program_new()}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
      {created ? (
        <OnDemand open={creating} onFailed={() => setCreating(false)}>
          <CreateProgramDialog open={creating} onOpenChange={setCreating} />
        </OnDemand>
      ) : null}
    </SidebarMenu>
  )
}

/** The theme choices of Settings → Appearance, one menu away. */
function ThemeMenuGroup() {
  const { theme } = useTheme()
  const setTheme = useSetTheme()
  return (
    <DropdownMenuGroup>
      <DropdownMenuLabel>{m.settings_theme_label()}</DropdownMenuLabel>
      <DropdownMenuRadioGroup value={theme} onValueChange={(value) => setTheme(value as Theme)}>
        {THEME_OPTIONS.map(({ value, label, icon: Icon }) => (
          <DropdownMenuRadioItem key={value} value={value}>
            <Icon aria-hidden />
            {label()}
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </DropdownMenuGroup>
  )
}

function AccountMenu() {
  const { user } = useAuth()
  const [signingOut, setSigningOut] = useState(false)
  if (!user) return null
  return (
    <SidebarMenuItem>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <SidebarMenuButton
              size="lg"
              tooltip={user.display_name}
              className="aria-expanded:bg-muted"
              aria-label={m.academics_account_menu()}
            />
          }
        >
          <UserAvatar name={user.display_name} src={user.avatar_url} />
          <div className="grid flex-1 text-left text-sm leading-tight">
            <span className="truncate font-medium">{user.display_name}</span>
            {user.email ? <span className="truncate text-xs">{user.email}</span> : null}
          </div>
          <ChevronsUpDown aria-hidden className="ml-auto" />
        </DropdownMenuTrigger>
        <DropdownMenuContent className="w-56" side="right" align="end" sideOffset={4}>
          <DropdownMenuGroup>
            <DropdownMenuLabel className="grid text-sm leading-tight font-normal">
              <span className="truncate font-medium text-foreground">{user.display_name}</span>
              {user.email ? (
                <span className="truncate text-xs text-muted-foreground">{user.email}</span>
              ) : null}
            </DropdownMenuLabel>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <ThemeMenuGroup />
          {user.signs_in ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onClick={() => setSigningOut(true)}>
                <LogOut aria-hidden />
                {m.home_sign_out()}
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      <SignOutDialog open={signingOut} onOpenChange={setSigningOut} />
    </SidebarMenuItem>
  )
}

/**
 * The assistant (M12): the row opens its full page at the conversation it showed last; the small
 * button on its right, always shown, opens or closes the side panel (also `Cmd/Ctrl + J`). Past
 * conversations are listed on the page itself. The interface tour points at the row.
 */
function AssistantNavItem({
  assistant,
  programId,
  active,
}: {
  assistant: AssistantContribution
  programId: string
  active: boolean
}) {
  const open = useSyncExternalStore(assistant.panel.subscribe, assistant.panel.isOpen)
  // The row goes back to the conversation the page showed last.
  const resume = useSyncExternalStore(assistant.page.subscribe, assistant.page.sessionId)
  const ctx = useCommandContext()
  const label = m.academics_nav_assistant()
  const panelLabel = active
    ? m.assistant_continue_in_panel()
    : open
      ? m.assistant_close_panel()
      : m.assistant_open_in_panel()
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        data-tour="assistant"
        tooltip={label}
        isActive={active}
        render={
          <HistoryLink
            href={`${programPath(programId)}/assistant${resume ? `/${resume}` : ''}`}
            aria-current={active ? 'page' : undefined}
          />
        }
      >
        <MessageCircle aria-hidden />
        <span className="truncate">{label}</span>
      </SidebarMenuButton>
      <Tooltip>
        <TooltipTrigger
          render={
            <SidebarMenuAction
              aria-label={panelLabel}
              aria-pressed={active ? undefined : open}
              className="aria-pressed:bg-sidebar-accent aria-pressed:text-sidebar-accent-foreground"
              onClick={() => assistant.open(ctx)}
            />
          }
        >
          <PictureInPicture2 aria-hidden />
        </TooltipTrigger>
        <TooltipContent side="right">
          {panelLabel} <Kbd>{formatHotkey('mod+j')}</Kbd>
        </TooltipContent>
      </Tooltip>
    </SidebarMenuItem>
  )
}

/** Collapses or expands the sidebar; at the top of the content, or of the sidebar in the app. */
export function SidebarToggle({ className }: { className?: string }) {
  const { open } = useSidebar()
  return (
    <SidebarTrigger
      className={className}
      aria-label={open ? m.academics_sidebar_collapse() : m.academics_sidebar_expand()}
    />
  )
}

/**
 * The left navigation of the signed-in app on a computer (M02 §5.1): the shadcn sidebar that
 * collapses to an icon rail. Phones have the tab bar instead (M17).
 */
export function AppSidebar({ programId }: { programId: string }) {
  const settings = useSettingsDialog()
  const pathname = useLocation({ select: (l) => l.pathname })
  const programs = usePrograms().data?.items ?? []
  const program = programs.find((p) => p.id === programId)
  const assistant = useModules().find((module) => module.assistant)?.assistant

  return (
    <Sidebar collapsible="icon" data-tour="sidebar">
      <SidebarWindowBar>
        <SidebarToggle className="group-data-[collapsible=icon]:hidden" />
      </SidebarWindowBar>
      <SidebarHeader className="app-window:pt-0 mac-window:group-data-[collapsible=icon]:pt-2">
        {/* Keeps the switcher's height while the Programs load, so the entries below stay put. */}
        {program ? (
          <ProgramHeader programs={programs} current={program} />
        ) : (
          <div className="h-14" />
        )}
      </SidebarHeader>
      <SidebarContent>
        <nav
          aria-label={m.academics_sidebar_label()}
          className="flex min-h-0 flex-1 flex-col gap-2"
        >
          <SidebarGroup className="pb-0">
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  data-tour="command-palette"
                  tooltip={`${m.commands_open()} (${formatHotkey('mod+k')})`}
                  onClick={() => openCommandPalette()}
                >
                  <Search aria-hidden />
                  <span className="truncate">{m.commands_open()}</span>
                  <Kbd className="ml-auto group-data-[collapsible=icon]:hidden">
                    {formatHotkey('mod+k')}
                  </Kbd>
                </SidebarMenuButton>
              </SidebarMenuItem>
              {assistant ? (
                <AssistantNavItem
                  assistant={assistant}
                  programId={programId}
                  active={ASSISTANT_PAGE.test(pathname)}
                />
              ) : null}
            </SidebarMenu>
          </SidebarGroup>

          <SidebarWork programId={programId} pathname={pathname} />
          <SidebarPins programId={programId} pathname={pathname} />
          <SidebarProgramLinks programId={programId} pathname={pathname} />
        </nav>
      </SidebarContent>
      <SidebarFooter>
        <SidebarSeparator className="mx-0" />
        <SidebarGroup className="p-0">
          <SidebarGroupLabel className={GROUP_LABEL}>
            {m.academics_sidebar_system()}
          </SidebarGroupLabel>
          <StatusBar />
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton
                tooltip={m.settings_title()}
                isActive={settings.target?.level === 'account'}
                onClick={() => settings.open({ level: 'account' })}
                onPointerEnter={() => settings.prepare({ level: 'account' })}
                onFocus={() => settings.prepare({ level: 'account' })}
              >
                <Settings aria-hidden />
                <span>{m.settings_title()}</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarGroup>
        <SidebarMenu>
          <AccountMenu />
        </SidebarMenu>
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  )
}
