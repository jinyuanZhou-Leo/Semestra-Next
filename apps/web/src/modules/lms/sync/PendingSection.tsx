import type { SyncAnnouncement, SyncAnnouncementUnread, SyncItem } from '@semestra/api-client'
import { Megaphone } from 'lucide-react'
import { UsageLimitNotice, useAiGate } from '@/components/AiRequired'
import { PanelFold, PanelHeading, PanelRow } from '@/components/StatusPanel'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { ItemGroup } from '@/ui/item'
import { Spinner } from '@/ui/spinner'
import { useAssignmentDetails } from '../assignment/target'
import type { SyncAnswers } from './answers'
import { unreadReason, waitingCount } from './labels'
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
 * that mention changed dates (§4.7), to review (desktop only, as the review is): the review is
 * where they are imported or, after a confirmation, discarded. There is no "Ignore" here, as an
 * announcement's changes are not read again once discarded. Then the announcements whose changes
 * could not be read (the monthly AI limit, the model's error), to read again or ignore (to the
 * ignored items, where they can still be read again), and the ones being read again.
 */
export function PendingSection({
  pending,
  announcements,
  unread,
  onReview,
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
  unread: readonly SyncAnnouncementUnread[]
  /** Opens the review of an announcement's changes. */
  onReview: (announcement: SyncAnnouncement) => void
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
  // At the monthly AI limit, reading again would stop the same way: said once above them.
  const limited = useAiGate('extraction')?.block === 'usage_limit'
  const listed = unread.filter((a) => a.state !== 'ignored')
  if (pending.length === 0 && announcements.length === 0 && listed.length === 0) return null
  const rows = pendingRows(pending, { provider, answers, broken, onImport, onDelete })
  return (
    <section className="flex flex-col gap-1">
      <PanelHeading count={waitingCount({ pending, announcements, announcements_unread: unread })}>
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
        {limited && listed.length > 0 ? <UsageLimitNotice className="my-1" /> : null}
        {listed.map((announcement) => (
          <PanelFold
            key={announcement.announcement_id}
            leaving={answers.leaving(announcement.announcement_id)}
          >
            <PanelRow
              icon={Megaphone}
              title={announcement.title}
              {...course(announcement.course_id, announcement.course)}
              detail={
                announcement.state === 'reading'
                  ? m.lms_sync_announcement_reading()
                  : unreadReason(announcement.error_code)
              }
            >
              {announcement.state === 'reading' ? (
                <Spinner className="size-4 text-muted-foreground" />
              ) : (
                <PanelActions
                  actions={[
                    {
                      id: 'ignore',
                      label: m.lms_sync_ignore(),
                      tone: 'quiet',
                      disabled: answers.busy,
                      run: () => answers.ignoreUnread([announcement.announcement_id]),
                    },
                    {
                      id: 'read-again',
                      label: m.lms_sync_read_again(),
                      tone: 'main',
                      disabled: answers.busy || limited,
                      run: () => answers.readAgain([announcement.announcement_id]),
                    },
                  ]}
                />
              )}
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
