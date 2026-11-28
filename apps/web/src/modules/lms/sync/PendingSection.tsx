import type { SyncAnnouncement, SyncItem } from '@semestra/api-client'
import { ClipboardPlus, Megaphone, Trash2 } from 'lucide-react'
import { PanelFold, PanelHeading, PanelRow } from '@/components/StatusPanel'
import { formatDate } from '@/lib/format'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { ItemGroup } from '@/ui/item'
import { useAssignmentDetails } from '../assignment/target'
import type { SyncAnswers } from './answers'
import { fieldLabel, pendingCount } from './labels'
import { type CourseOf, fieldIcon, Values } from './rows'

/**
 * What waits for the user (M09 §4.1): new assignments to import or ignore, assignments deleted on
 * the platform to keep or delete (after a confirmation), fields both sides changed, and
 * announcements that mention changed dates (M09 §4.3) to review or ignore. An assignment's row
 * opens its details (M09 §7.3).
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
  const { busy, leaving } = answers
  const details = useAssignmentDetails()
  const show = (item: SyncItem) => () => {
    onClose()
    details.open(item.course_id, item.external_id)
  }
  if (pending.length === 0 && announcements.length === 0) return null
  return (
    <section className="flex flex-col gap-1">
      <PanelHeading count={pendingCount({ pending, announcements })}>
        {m.lms_sync_pending()}
      </PanelHeading>
      <ItemGroup className="gap-0 has-data-[size=xs]:gap-0">
        {announcements.map((announcement) => (
          <PanelFold key={announcement.session_id} leaving={leaving(announcement.session_id)}>
            <PanelRow
              icon={Megaphone}
              title={announcement.title}
              {...course(announcement.course_id, announcement.course)}
              detail={m.lms_sync_announcement_changes({ count: announcement.changes })}
              onOpen={() => onReview(announcement)}
            >
              <Button
                size="xs"
                variant="ghost"
                disabled={busy}
                onClick={() => onIgnore(announcement)}
              >
                {m.lms_sync_ignore()}
              </Button>
              <Button size="xs" variant="outline" onClick={() => onReview(announcement)}>
                {m.lms_sync_review()}
              </Button>
            </PanelRow>
          </PanelFold>
        ))}
        {pending.map((item) =>
          item.kind === 'new' ? (
            <PanelFold key={item.id} leaving={leaving(item.id)}>
              <PanelRow
                icon={ClipboardPlus}
                title={item.title}
                {...course(item.course_id, item.course)}
                detail={
                  item.due_at
                    ? m.lms_sync_panel_new_due({ due: formatDate(item.due_at, { short: true }) })
                    : m.lms_sync_kind_new()
                }
                onOpen={show(item)}
              >
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => answers.setDismissed([item], true)}
                >
                  {m.lms_sync_ignore()}
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={broken}
                  onClick={() => onImport([item])}
                >
                  {m.lms_sync_import()}
                </Button>
              </PanelRow>
            </PanelFold>
          ) : item.kind === 'removed' ? (
            <PanelFold key={item.id} leaving={leaving(item.id)}>
              <PanelRow
                icon={Trash2}
                title={item.title}
                {...course(item.course_id, item.course)}
                detail={m.lms_sync_removed({ provider })}
                onOpen={show(item)}
              >
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => answers.settle(item, 'keep')}
                >
                  {m.lms_sync_keep()}
                </Button>
                <Button
                  size="xs"
                  variant="destructive"
                  disabled={busy}
                  onClick={() => onDelete(item)}
                >
                  {m.lms_sync_delete()}
                </Button>
              </PanelRow>
            </PanelFold>
          ) : (
            (item.conflicts ?? []).map((conflict) => (
              <PanelFold
                key={`${item.id}:${conflict.field}`}
                leaving={leaving(`${item.id}:${conflict.field}`)}
              >
                <PanelRow
                  icon={fieldIcon(conflict.field)}
                  title={m.lms_sync_change({
                    title: item.title,
                    field: fieldLabel(conflict.field),
                  })}
                  {...course(item.course_id, item.course)}
                  detail={
                    <>
                      <Values field={conflict.field} from={conflict.mine} to={conflict.platform} />
                      {conflict.edited ? ` · ${m.lms_sync_yours_changed()}` : null}
                    </>
                  }
                  onOpen={show(item)}
                >
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => answers.resolveField(item.id, conflict.field, 'mine')}
                  >
                    {m.lms_sync_keep()}
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() => answers.resolveField(item.id, conflict.field, 'platform')}
                  >
                    {m.lms_sync_update()}
                  </Button>
                </PanelRow>
              </PanelFold>
            ))
          ),
        )}
      </ItemGroup>
    </section>
  )
}
