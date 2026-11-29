import type { SyncAnnouncement, SyncItem } from '@semestra/api-client'
import { Megaphone } from 'lucide-react'
import { PanelFold, PanelHeading, PanelRow } from '@/components/StatusPanel'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { ItemGroup } from '@/ui/item'
import { useAssignmentDetails } from '../assignment/target'
import type { SyncAnswers } from './answers'
import { pendingCount } from './labels'
import { type RowAction, pendingRows } from './pending-rows'
import type { CourseOf } from './rows'

/** How the panel draws a row's answers (`RowAction.tone`). */
export const PANEL_VARIANT = { quiet: 'ghost', main: 'outline', danger: 'destructive' } as const

export function PanelActions({ actions }: { actions: RowAction[] }) {
  return actions.map((action) => (
    <Button
      key={action.id}
      size="xs"
      variant={PANEL_VARIANT[action.tone]}
      disabled={action.disabled}
      onClick={action.run}
    >
      {action.label}
    </Button>
  ))
}

/**
 * What waits for the user (M09 §4.1, rows from `pendingRows`): new assignments to import or
 * ignore, assignments deleted on the platform to keep or delete (after a confirmation), and fields
 * both sides changed; an assignment's row opens its details (M09 §7.3). Above them, announcements
 * that mention changed dates (§4.3), to review or ignore (desktop only: the review is).
 */
export function PendingSection({
  pending,
  announcements,
  onReview,
  onIgnore,
  provider,
  broken,
  answers,
  course,
  onImport,
  onDelete,
  onClose,
}: {
  pending: readonly SyncItem[]
  announcements: readonly SyncAnnouncement[]
  /** Opens the review of an announcement's changes. */
  onReview: (announcement: SyncAnnouncement) => void
  /** Leaves an announcement's changes out (discards their import). */
  onIgnore: (announcement: SyncAnnouncement) => void
  provider: string
  /** The connection is broken: nothing can be imported. */
  broken: boolean
  answers: SyncAnswers
  course: CourseOf
  onImport: (items: SyncItem[]) => void
  onDelete: (item: SyncItem) => void
  onClose: () => void
}) {
  const details = useAssignmentDetails()
  if (pending.length === 0 && announcements.length === 0) return null
  const rows = pendingRows(pending, { provider, answers, broken, onImport, onDelete })
  return (
    <section className="flex flex-col gap-1">
      <PanelHeading count={pendingCount(pending) + announcements.length}>
        {m.lms_sync_pending()}
      </PanelHeading>
      <ItemGroup className="gap-0 has-data-[size=xs]:gap-0">
        {announcements.map((announcement) => (
          <PanelFold
            key={announcement.session_id}
            leaving={answers.leaving(announcement.session_id)}
          >
            <PanelRow
              icon={Megaphone}
              title={announcement.title}
              {...course(announcement.course_id, announcement.course)}
              detail={m.lms_sync_announcement_changes({ count: announcement.changes })}
              onOpen={() => onReview(announcement)}
            >
              <PanelActions
                actions={[
                  {
                    id: 'ignore',
                    label: m.lms_sync_ignore(),
                    tone: 'quiet',
                    disabled: answers.busy,
                    run: () => onIgnore(announcement),
                  },
                  {
                    id: 'review',
                    label: m.lms_sync_review(),
                    tone: 'main',
                    disabled: false,
                    run: () => onReview(announcement),
                  },
                ]}
              />
            </PanelRow>
          </PanelFold>
        ))}
        {rows.map((row) => (
          <PanelFold key={row.key} leaving={answers.leaving(row.key)}>
            <PanelRow
              icon={row.icon}
              title={row.title}
              {...course(row.item.course_id, row.item.course)}
              detail={row.detail}
              onOpen={() => {
                onClose()
                details.open(row.item.course_id, row.item.external_id)
              }}
            >
              <PanelActions actions={row.actions} />
            </PanelRow>
          </PanelFold>
        ))}
      </ItemGroup>
    </section>
  )
}
