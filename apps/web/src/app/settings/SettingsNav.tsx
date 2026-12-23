import {
  BarChart3,
  BellRing,
  BookOpen,
  Boxes,
  CalendarDays,
  CalendarRange,
  ChevronsUpDown,
  Database,
  FolderOpen,
  GraduationCap,
  Info,
  Laptop,
  ListChecks,
  type LucideIcon,
  Palette,
  Plug,
  Puzzle,
  School,
  SlidersHorizontal,
  Sparkles,
  UserRound,
} from 'lucide-react'
import { type KeyboardEvent, useEffect, useRef, useState } from 'react'
import { courseColor, courseLabel } from '@/modules/academics/color'
import { m } from '@/paraglide/messages'
import {
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
} from '@/ui/sidebar'
import type { SettingsGroup, SettingsLevel } from '../extensions'
import { CLUSTER_TITLES, type NavGroup, clusterNavigation, groupTitle } from './groups'
import { ScopePicker } from './ScopePicker'
import type { PathIds, SettingsPath } from './scope-path'

const GROUP_ICONS: Record<SettingsGroup, LucideIcon> = {
  general: SlidersHorizontal,
  grades: GraduationCap,
  account: UserRound,
  preferences: Palette,
  notifications: BellRing,
  calendar: CalendarDays,
  'ai-models': Boxes,
  'ai-usage': BarChart3,
  'ai-sem': Sparkles,
  'api-mcp': Plug,
  tasks: ListChecks,
  files: FolderOpen,
  lms: School,
  plugins: Puzzle,
  data: Database,
  desktop: Laptop,
  about: Info,
}

/** The groups of each level the sidebar lists. */
export type NavLevels = Record<SettingsLevel, readonly NavGroup[]>

type Props = {
  path: SettingsPath
  groups: NavLevels
  /** The entry on screen; none while searching. */
  active?: { level: SettingsLevel; group?: SettingsGroup }
  /** Opens a level's group; `ids` is the Program, term and course around it afterwards. */
  onOpen: (level: SettingsLevel, group: SettingsGroup | undefined, ids: PathIds) => void
  /** Starts the code and data of a group (hover, focus). */
  onPrepare: (level: SettingsLevel, group: NavGroup) => void
}

const ITEM = 'data-settings-nav-item'

/**
 * The settings sidebar (M11 §5.2): every category in one list, like System Settings. Account
 * settings sit under Personal, AI and Features; the Program on screen is a section named after it
 * (switch Program from its heading); a term and a course are picked in "Terms and courses", and a
 * picked course lists its groups below it. System settings close the list.
 *
 * One Tab stop (the entry on screen); the arrow keys move between entries (WAI-ARIA roving focus).
 */
export function SettingsNav({ path, groups, active, onOpen, onPrepare }: Props) {
  const { program, term, course } = path
  const ids: PathIds = {
    programId: program?.id,
    termId: term?.id,
    courseId: course ? course.id : null,
  }
  const [termPickerOpen, setTermPickerOpen] = useState(false)
  const [coursePickerOpen, setCoursePickerOpen] = useState(false)
  const runs = clusterNavigation(groups.account, 'account')
  const system = runs.filter((run) => run.cluster === 'system')
  const isActive = (level: SettingsLevel, group?: SettingsGroup) =>
    active?.level === level && (group === undefined || active.group === group)
  // The open entry is kept in view (a course's groups sit at the bottom of a long list): when the
  // dialog opens it is centred, afterwards the list only moves when the entry is out of sight, so
  // clicking a visible one leaves the list where it is. A course's entry brings its groups along.
  const nav = useRef<HTMLElement>(null)
  const placed = useRef(false)
  const shown = active ? `${active.level}:${active.group ?? ''}` : null
  useEffect(() => {
    if (shown === null) return
    const entry = nav.current?.querySelector('[aria-current="page"]')
    const block = entry?.closest('[data-sidebar="menu-sub"]')?.closest('li') ?? entry
    block?.scrollIntoView({ block: placed.current ? 'nearest' : 'center' })
    placed.current = true
  }, [shown])
  // The entry that takes Tab: the one on screen, else the first.
  const tabStop = active ? `${active.level}:${active.group}` : null
  const first = groups.account[0] ? `account:${groups.account[0].id}` : null
  const tabIndex = (key: string) => (key === (tabStop ?? first) ? 0 : -1)

  const groupItem = (level: SettingsLevel, group: NavGroup) => {
    const Icon = GROUP_ICONS[group.id]
    const on = isActive(level, group.id)
    const key = `${level}:${group.id}`
    return (
      <SidebarMenuItem key={key}>
        <SidebarMenuButton
          {...{ [ITEM]: '' }}
          tabIndex={tabIndex(key)}
          onKeyDown={moveFocus}
          isActive={on}
          aria-current={on ? 'page' : undefined}
          onPointerEnter={() => onPrepare(level, group)}
          onFocus={() => onPrepare(level, group)}
          onClick={() => onOpen(level, group.id, ids)}
        >
          <Icon aria-hidden />
          <span>{groupTitle(group.id, level)}</span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    )
  }

  const run = (cluster: (typeof runs)[number]) => (
    <SidebarGroup key={cluster.cluster ?? 'all'}>
      {cluster.cluster ? (
        <SidebarGroupLabel>{CLUSTER_TITLES[cluster.cluster]()}</SidebarGroupLabel>
      ) : null}
      <SidebarGroupContent>
        <SidebarMenu>{cluster.groups.map((group) => groupItem('account', group))}</SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  )

  const termRow = useRef<HTMLButtonElement>(null)
  const courseRow = useRef<HTMLButtonElement>(null)
  /** The groups of the picked term or course, indented under its row. */
  const subGroups = (level: 'term' | 'course', list: readonly NavGroup[]) => (
    <SidebarMenuSub>
      {list.map((group) => {
        const on = isActive(level, group.id)
        const key = `${level}:${group.id}`
        return (
          <SidebarMenuSubItem key={key}>
            <SidebarMenuSubButton
              render={(props) => <button type="button" {...props} />}
              {...{ [ITEM]: '' }}
              tabIndex={tabIndex(key)}
              isActive={on}
              aria-current={on ? 'page' : undefined}
              onKeyDown={moveFocus}
              onPointerEnter={() => onPrepare(level, group)}
              onFocus={() => onPrepare(level, group)}
              onClick={() => onOpen(level, group.id, ids)}
            >
              <span>{groupTitle(group.id, level)}</span>
            </SidebarMenuSubButton>
          </SidebarMenuSubItem>
        )
      })}
    </SidebarMenuSub>
  )
  const courses = path.courses ?? []

  return (
    <nav
      ref={nav}
      aria-label={m.settings_title()}
      className="pb-2 [&_[data-settings-nav-item]]:scroll-my-6"
    >
      {runs.filter((r) => r.cluster !== 'system').map(run)}
      {program ? (
        <SidebarGroup>
          <SidebarGroupLabel className="pr-8 font-medium text-sidebar-foreground">
            <span className="truncate">{program.name}</span>
          </SidebarGroupLabel>
          {path.programs.length > 1 ? (
            <ScopePicker
              label={m.settings_path_pick_program()}
              search={m.settings_path_search_program()}
              items={path.programs.map((p) => ({ id: p.id, label: p.name }))}
              value={program.id}
              trigger={<SidebarGroupAction className="top-2 w-6" />}
              onPick={(id) => onOpen('program', undefined, { programId: id, courseId: null })}
            />
          ) : null}
          <SidebarGroupContent>
            <SidebarMenu>{groups.program.map((group) => groupItem('program', group))}</SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      ) : null}
      {program ? (
        <SidebarGroup>
          <SidebarGroupLabel>{m.settings_nav_terms_courses()}</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {/* A row picks the term or course (like the switchers of the app's sidebar); the
                  settings of the picked one are the entries under it. */}
              <SidebarMenuItem>
                <SidebarMenuButton
                  ref={termRow}
                  {...{ [ITEM]: '' }}
                  tabIndex={tabIndex('term:pick')}
                  onKeyDown={moveFocus}
                  aria-haspopup="listbox"
                  aria-expanded={termPickerOpen}
                  onPointerEnter={() => groups.term[0] && onPrepare('term', groups.term[0])}
                  onClick={() => setTermPickerOpen(true)}
                >
                  <CalendarRange aria-hidden />
                  <ScopeName kind={m.settings_path_term()} name={term?.name} />
                  <ChevronsUpDown aria-hidden className="ml-auto text-muted-foreground" />
                </SidebarMenuButton>
                <ScopePicker
                  label={m.settings_path_pick_term()}
                  search={m.settings_path_search_term()}
                  items={(path.terms ?? []).map((t) => ({
                    id: t.id,
                    label: t.name,
                    current: t.id === path.currentTermId,
                  }))}
                  value={term?.id}
                  open={termPickerOpen}
                  onOpenChange={(next) => {
                    setTermPickerOpen(next)
                    if (!next) termRow.current?.focus()
                  }}
                  anchor={termRow}
                  onPick={(id) =>
                    onOpen('term', 'general', { programId: program.id, termId: id, courseId: null })
                  }
                />
                {term ? subGroups('term', groups.term) : null}
              </SidebarMenuItem>
              {term ? (
                <SidebarMenuItem>
                  <SidebarMenuButton
                    ref={courseRow}
                    {...{ [ITEM]: '' }}
                    tabIndex={tabIndex('course:pick')}
                    onKeyDown={moveFocus}
                    aria-haspopup="listbox"
                    aria-expanded={coursePickerOpen}
                    onPointerEnter={() => groups.course[0] && onPrepare('course', groups.course[0])}
                    onClick={() => setCoursePickerOpen(true)}
                  >
                    {course ? (
                      <span
                        aria-hidden
                        className="mx-[3px] size-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: courseColor(course) }}
                      />
                    ) : (
                      <BookOpen aria-hidden />
                    )}
                    <ScopeName
                      kind={m.settings_path_course()}
                      name={course ? courseLabel(course) : undefined}
                    />
                    <ChevronsUpDown aria-hidden className="ml-auto text-muted-foreground" />
                  </SidebarMenuButton>
                  <ScopePicker
                    label={m.settings_path_pick_course()}
                    search={m.settings_path_search_course()}
                    empty={courses.length === 0 ? m.settings_path_no_courses() : undefined}
                    items={courses.map((c) => ({
                      id: c.id,
                      label: courseLabel(c),
                      color: courseColor(c),
                    }))}
                    value={course?.id}
                    open={coursePickerOpen}
                    onOpenChange={(next) => {
                      setCoursePickerOpen(next)
                      if (!next) courseRow.current?.focus()
                    }}
                    anchor={courseRow}
                    onPick={(id) =>
                      onOpen('course', 'general', {
                        programId: program.id,
                        termId: term.id,
                        courseId: id,
                      })
                    }
                  />
                  {course ? subGroups('course', groups.course) : null}
                </SidebarMenuItem>
              ) : null}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      ) : null}
      {system.map(run)}
    </nav>
  )
}

/** "Term · Fall term", or the prompt to pick one. */
function ScopeName({ kind, name }: { kind: string; name?: string }) {
  return (
    <span className="min-w-0 truncate">
      {kind}
      <span className="text-muted-foreground">
        {' · '}
        {name ?? m.settings_nav_choose()}
      </span>
    </span>
  )
}

/** ↑ ↓ Home End move between the entries; Tab leaves the list. */
function moveFocus(event: KeyboardEvent<HTMLElement>) {
  const keys = ['ArrowDown', 'ArrowUp', 'Home', 'End']
  const nav = event.currentTarget.closest('nav')
  if (!keys.includes(event.key) || !nav) return
  const items = [...nav.querySelectorAll<HTMLElement>(`[${ITEM}]`)]
  const at = items.indexOf(event.currentTarget)
  if (at < 0) return
  event.preventDefault()
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? items.length - 1
        : (at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
  items[next]?.focus()
}
