import type { ReactNode } from 'react'
import {
  BoardEditActions,
  EditLayoutButton,
  useBoardEditHint,
  useBoardEditing,
} from '../board/BoardToolbar'
import { Separator } from '@/ui/separator'
import { useHasHostAction, useHostAction } from '../commands/bus'
import { ShellToolbar } from './ShellToolbar'

/**
 * The header every page on the right side shares (title, subtitle, actions, optional tabs), so
 * a term, a course, the Today page and a table page look alike. The breadcrumb goes into the app
 * shell's top row next to the sidebar button (the shell draws the separator before it), so the
 * title sits right under it. Its height never changes: a page that can have a subtitle (or a
 * board, whose edit hint takes its place) always keeps that line, and while the board is edited
 * the edit controls take the place of the header's buttons and the subtitle (M10 §5.2).
 */
export function PageHeader({
  title,
  switcher,
  breadcrumb,
  subtitle,
  actions,
  children,
}: {
  title: string
  /** Next to the title, e.g. a menu to jump to a sibling. */
  switcher?: ReactNode
  /** The parents of this page, in the shell's top row. */
  breadcrumb?: ReactNode
  /**
   * Left out on a page that never has one, which then has no subtitle line. `null` keeps the line
   * empty (a subtitle still loading, a course without a separate title, a board's edit hint).
   */
  subtitle?: ReactNode
  /** Icon buttons on the right, after "Edit cards" when the page has a board. */
  actions?: ReactNode
  /** The tab bar, when the page has tabs. */
  children?: ReactNode
}) {
  useHostAction('header.shown', () => {})
  const editing = useBoardEditing()
  const hint = useBoardEditHint()
  // "Edit cards" acts on the page, the other buttons on what the page is about: a line between.
  const board = useHasHostAction('board.shown')
  return (
    <header className="space-y-0.5 px-6 pt-1 app-window:pt-2">
      {breadcrumb ? (
        <ShellToolbar>
          <div data-shell-breadcrumb className="flex min-w-0 items-center">
            {breadcrumb}
          </div>
        </ShellToolbar>
      ) : null}
      <div className="flex min-h-8 items-center justify-between gap-4">
        <div className="flex min-w-0 items-center gap-1">
          <h1 className="min-w-0 truncate font-heading text-2xl font-semibold tracking-tight">
            {title}
          </h1>
          {switcher}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {editing ? (
            <BoardEditActions />
          ) : (
            <>
              <EditLayoutButton />
              {board && actions ? (
                <Separator
                  orientation="vertical"
                  className="mx-1 data-vertical:h-4 data-vertical:self-center"
                />
              ) : null}
              {actions}
            </>
          )}
        </div>
      </div>
      {subtitle !== undefined || editing ? (
        <div className="min-h-5 truncate text-sm text-muted-foreground">
          {editing ? hint : subtitle}
        </div>
      ) : null}
      {children ? <div className="pt-2">{children}</div> : null}
    </header>
  )
}
