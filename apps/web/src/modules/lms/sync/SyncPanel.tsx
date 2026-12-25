import type { SyncItem, SyncStatus, SyncSummary } from '@semestra/api-client'
import { lmsSyncRequestMutation } from '@semestra/api-client/react-query'
import { useMutation } from '@tanstack/react-query'
import { RefreshCw, Settings2 } from 'lucide-react'
import { useSettingsDialog } from '@/app/settings/use-settings-dialog'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { useNow } from '@/hooks/use-now'
import { useDialogTarget } from '@/lib/dialog-target'
import { errorMessage, toastError } from '@/lib/errors'
import { cn } from '@/lib/utils'
import { courseColor } from '@/modules/academics/color'
import { useCourses } from '@/modules/academics/queries'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { PopoverDescription, PopoverHeader, PopoverTitle } from '@/ui/popover'
import { Progress } from '@/ui/progress'
import { Spinner } from '@/ui/spinner'
import { openImport } from '@/modules/imports/launcher'
import { importAssignments } from '../import/assignments'
import { useSyncAnswers } from './answers'
import { ScrollArea } from '@/ui/scroll-area'
import { CalendarLines } from './CalendarNote'
import { byCourse } from './labels'
import { MoreSections } from './MoreSections'
import { PendingSection } from './PendingSection'
import { ProblemList } from './ProblemList'
import { RecentSection } from './RecentSection'
import type { CourseOf } from './rows'
import { syncHeadline, useProgramId, useSync, useSyncSummary } from './status'

/**
 * The panel of the LMS status line (M09 §4.4). The header (platform, last sync, "Sync now")
 * stays put while the rest scrolls: what waits for the user (new assignments, values both sides
 * changed, items deleted on the platform, announcements that mention changed dates), what the sync changed lately (each assignment change
 * can be put back, and that undone; course materials that came, changed or went open from here),
 * the fields the user set apart from the platform (each can take the platform's value again), the
 * ignored new items and the materials the user removed (each can be restored), every list grouped
 * by course.
 */
export default function SyncPanel({ onClose }: { onClose: () => void }) {
  const programId = useProgramId()
  const { status, provider } = useSync(programId)
  const { summary } = useSyncSummary(programId)
  if (!programId || !status || !summary || !provider) return <Spinner className="mx-auto" />
  return (
    <Panel
      programId={programId}
      status={status}
      summary={summary}
      provider={provider}
      onClose={onClose}
    />
  )
}

function Panel({
  programId,
  status,
  summary,
  provider,
  onClose,
}: {
  programId: string
  status: SyncStatus
  summary: SyncSummary
  provider: string
  onClose: () => void
}) {
  const settings = useSettingsDialog()
  const now = useNow()
  const deleting = useDialogTarget<SyncItem>()
  const answers = useSyncAnswers(programId)
  const colors = new Map(
    (useCourses(programId).data?.items ?? []).map((course) => [course.id, courseColor(course)]),
  )
  // What it queues comes back as `lms.sync.updated`.
  const request = useMutation({ ...lmsSyncRequestMutation(), onError: toastError })
  const importItems = async (items: SyncItem[]) => {
    onClose()
    for (const group of byCourse(items)) {
      try {
        await importAssignments(
          group.courseId,
          group.items.map((i) => i.external_id),
          provider,
        )
      } catch (error) {
        toastError(error)
        return
      }
    }
  }
  const openSettings = () => {
    onClose()
    settings.open({ level: 'account', group: 'lms' })
  }

  const syncing = summary.syncing || request.isPending
  const broken = summary.connection_error
    ? errorMessage({ error: { code: summary.connection_error } })
    : null
  const shownRound = syncing ? (summary.round ?? null) : null
  const headline = syncHeadline(summary, now, syncing)
  const course: CourseOf = (id, code) => ({ course: code, color: colors.get(id) })
  const shared = { provider, answers, course }

  return (
    <div className="-m-4 flex max-h-[min(36rem,75vh)] flex-col">
      <div className="relative flex items-center gap-3 border-b py-3 pr-2.5 pl-4">
        <PopoverHeader className="min-w-0 flex-1 gap-0">
          <PopoverTitle className="truncate text-sm">{provider}</PopoverTitle>
          <PopoverDescription className={cn('text-xs tabular-nums', broken && 'text-destructive')}>
            {headline}
          </PopoverDescription>
        </PopoverHeader>
        {broken ? (
          <Button size="sm" onClick={openSettings}>
            {m.lms_sync_reconnect()}
          </Button>
        ) : (
          <div className="flex items-center gap-0.5">
            <Button
              variant="ghost"
              size="icon-sm"
              className="text-muted-foreground"
              aria-label={m.lms_sync_now()}
              disabled={syncing}
              onClick={() =>
                request.mutate({ path: { program_id: programId }, body: { force: true } })
              }
            >
              <RefreshCw aria-hidden className={cn(syncing && 'animate-spin')} />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              className="text-muted-foreground"
              aria-label={m.lms_sync_panel_settings()}
              onClick={openSettings}
            >
              <Settings2 aria-hidden />
            </Button>
          </div>
        )}
        {shownRound ? (
          <Progress
            value={(shownRound.done / shownRound.total) * 100}
            aria-label={headline}
            className="absolute inset-x-0 -bottom-px [&_[data-slot=progress-track]]:h-0.5 [&_[data-slot=progress-track]]:rounded-none"
          />
        ) : null}
      </div>

      <ScrollArea className="scroll-area-fade flex min-h-0 flex-1 flex-col [&>[data-slot=scroll-area-viewport]]:h-auto [&>[data-slot=scroll-area-viewport]]:min-h-0 [&>[data-slot=scroll-area-viewport]]:flex-1">
        <div className="flex flex-col gap-4 p-2 pb-3">
          {broken ? null : (
            <div className="flex flex-col px-2 empty:hidden">
              <ProblemList problems={status.problems} course={course} />
            </div>
          )}
          {broken ? null : (
            <CalendarLines status={summary} unreadable={false} className="px-2 pt-1" />
          )}
          <PendingSection
            {...shared}
            pending={status.pending}
            announcements={status.announcements}
            onReview={(announcement) => {
              onClose()
              void openImport({
                programId,
                mode: 'direct',
                source: 'session',
                sessionId: announcement.session_id,
              })
            }}
            broken={Boolean(broken)}
            onImport={(items) => void importItems(items)}
            onDelete={deleting.show}
            onClose={onClose}
          />
          <RecentSection
            {...shared}
            programId={programId}
            changes={status.recent}
            materials={status.materials}
            now={now}
            onClose={onClose}
          />
          <MoreSections
            {...shared}
            programId={programId}
            status={status}
            broken={Boolean(broken)}
            now={now}
            onImport={(items) => void importItems(items)}
            onClose={onClose}
          />
        </div>
      </ScrollArea>

      <ConfirmDialog
        {...deleting.props}
        title={m.lms_sync_delete_title({ title: deleting.target?.title ?? '' })}
        description={m.lms_sync_delete_description({ provider })}
        confirmLabel={m.lms_sync_delete()}
        onConfirm={() => {
          if (deleting.target) answers.settle(deleting.target, 'delete')
          deleting.close()
        }}
      />
    </div>
  )
}
