import type { Course, ImportSessionDetail } from '@semestra/api-client'
import { importsSessionRetry } from '@semestra/api-client'
import { useQueryClient } from '@tanstack/react-query'
import { CircleCheck, RefreshCw, X } from 'lucide-react'
import { useState } from 'react'
import { invalidateOperations } from '@/app/api'
import { UsageLimitNotice, useAiProblem } from '@/components/AiRequired'
import { useJob } from '@/hooks/use-job'
import { errorMessage, toastError } from '@/lib/errors'
import { cn } from '@/lib/utils'
import type { StartingPaste } from '@/modules/imports/starting-paste'
import { storeSession, useSessionActions } from '@/modules/imports/queries'
import { readingProgress } from '@/modules/imports/state'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Progress } from '@/ui/progress'
import { Spinner } from '@/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/tooltip'
import { MotionLi, useRowPresence } from '../presence'

/** What every block of a list gets: where it is, and how it is laid out. */
export type Shared = {
  programId: string
  courses: readonly Course[]
  hideCourse?: boolean
  /** Smaller, in a board card. */
  compact?: boolean
}

/** One import's block, in each of its states. */
export type BlockProps = Shared & {
  session: ImportSessionDetail
  anchor: string
  onClose: () => void
}

/** A block in the list: a tinted row that closes up as it goes. */
export function Block({
  id,
  compact,
  children,
}: {
  id?: string
  compact?: boolean
  children: React.ReactNode
}) {
  const presence = useRowPresence(null, { enter: false, padY: compact ? 6 : 10 })
  return (
    <MotionLi
      {...presence}
      id={id}
      data-import-review
      className={cn(
        'mt-1 scroll-mt-4 scroll-mb-4 bg-muted/70',
        compact ? 'rounded-lg px-2 py-1.5 text-sm' : 'rounded-2xl px-3 py-2.5',
      )}
    >
      {children}
    </MotionLi>
  )
}

/** The first line of a block: the state on the left, the text it read below it. */
export function Heading({
  icon,
  title,
  excerpt,
  compact,
  action,
}: {
  icon: React.ReactNode
  title: string
  excerpt?: string | null
  compact?: boolean
  action?: React.ReactNode
}) {
  return (
    <div className={cn('flex items-start', compact ? 'gap-2' : 'gap-3')}>
      <span
        className={cn(
          'flex shrink-0 items-center justify-center',
          compact ? 'size-4.5' : 'mt-0.5 size-5',
        )}
      >
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <div className="font-medium">{title}</div>
        {excerpt ? (
          <p className={cn('truncate text-muted-foreground', compact ? 'text-xs' : 'text-sm')}>
            {excerpt}
          </p>
        ) : null}
      </div>
      {action}
    </div>
  )
}

export const OPEN_CIRCLE = (
  <span className="size-full rounded-full border border-dashed border-muted-foreground/50" />
)

/** The × at the end of a block's first line. */
function CloseButton({
  label,
  disabled,
  onClick,
}: {
  label: string
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={label}
            disabled={disabled}
            onClick={onClick}
          />
        }
      >
        <X aria-hidden />
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

/** A text just sent: reading, from the moment the new to-do turned into it. */
export function StartingBlock({ entry, compact }: { entry: StartingPaste; compact?: boolean }) {
  return (
    <Block compact={compact}>
      <Heading
        compact={compact}
        icon={<Spinner className="size-4 text-muted-foreground" />}
        title={m.tasks_pasted_reading()}
        excerpt={entry.text.replace(/\s+/g, ' ').trim()}
      />
      <ReadingBar progress={0} compact={compact} />
    </Block>
  )
}

function ReadingBar({
  progress,
  label,
  compact,
}: {
  progress: number
  label?: string
  compact?: boolean
}) {
  return (
    <div className={cn('flex items-center gap-3 pt-2', compact ? 'pl-6.5' : 'pl-8')}>
      <Progress value={progress} className="flex-1" />
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
        {label ?? `${Math.round(progress)}%`}
      </span>
    </div>
  )
}

export function Reading({ session, anchor, compact }: BlockProps) {
  const job = useJob(session.job_id)
  const actions = useSessionActions(session.id)
  const progress = readingProgress(session, job.progress)
  return (
    <Block id={anchor} compact={compact}>
      <Heading
        compact={compact}
        icon={<Spinner className="size-4 text-muted-foreground" />}
        title={m.tasks_pasted_reading()}
        excerpt={session.excerpt}
        action={
          // Stopping ends the import: nothing was read yet to keep.
          <CloseButton
            label={m.ai_action_cancel()}
            disabled={actions.discarding}
            onClick={() => void actions.discard()}
          />
        }
      />
      <ReadingBar
        progress={progress}
        label={job.waiting ? job.stageLabel : undefined}
        compact={compact}
      />
    </Block>
  )
}

export function Failed({ session, anchor, compact }: BlockProps) {
  const queryClient = useQueryClient()
  const code = session.error_code ?? 'import.no_content'
  const problem = useAiProblem('extraction', code)
  const actions = useSessionActions(session.id)
  const [retrying, setRetrying] = useState(false)
  const busy = retrying || actions.discarding
  // The text is kept on the server: the same import is read again.
  const retry = () => {
    setRetrying(true)
    importsSessionRetry({ path: { session_id: session.id }, throwOnError: true })
      .then(({ data }) => {
        storeSession(queryClient, data)
        return invalidateOperations(queryClient, ['importsSessionList'])
      })
      .catch(toastError)
      .finally(() => setRetrying(false))
  }
  // Nothing found is said for what a pasted text is read for: its dates.
  const reason =
    problem?.title ??
    (code === 'import.no_content'
      ? m.tasks_pasted_no_dates()
      : errorMessage({ error: { code, params: {} } }))
  return (
    <Block id={anchor} compact={compact}>
      <Heading
        compact={compact}
        icon={OPEN_CIRCLE}
        title={m.tasks_pasted_failed()}
        excerpt={session.excerpt}
        action={
          // Seen: closing it ends the import (M08 §6.5).
          <CloseButton
            label={m.common_close()}
            disabled={busy}
            onClick={() => void actions.discard()}
          />
        }
      />
      {/* Why, and the one way forward, on one line under the text. */}
      <div className={cn('flex flex-wrap items-center gap-2 pt-2', compact ? 'pl-6.5' : 'pl-8')}>
        {problem?.limit ? (
          <UsageLimitNotice size="sm" />
        ) : (
          <>
            <p className={cn('mr-auto text-destructive', compact ? 'text-xs' : 'text-sm')}>
              {reason}
            </p>
            <Button
              variant={problem ? 'outline' : 'default'}
              size="sm"
              disabled={busy}
              onClick={retry}
            >
              <RefreshCw aria-hidden />
              {m.ai_action_retry()}
            </Button>
            {problem ? (
              <Button size="sm" onClick={problem.fix}>
                {problem.action}
              </Button>
            ) : null}
          </>
        )}
      </div>
    </Block>
  )
}

/** An import that found nothing new: one line until closed. */
export function Ended({ anchor, compact, onClose, text }: BlockProps & { text: string }) {
  const presence = useRowPresence(null, { enter: false, padY: 8 })
  return (
    <MotionLi
      {...presence}
      id={anchor}
      className={cn(
        'mt-1 flex items-center text-muted-foreground',
        compact ? 'gap-2 px-2 py-1.5 text-xs' : 'gap-3 px-3 py-2 text-sm',
      )}
    >
      <CircleCheck
        aria-hidden
        className={cn('shrink-0 text-primary', compact ? 'size-4.5' : 'size-5')}
      />
      <span className="min-w-0 flex-1">{text}</span>
      <Button variant="ghost" size="icon-xs" aria-label={m.common_close()} onClick={onClose}>
        <X aria-hidden />
      </Button>
    </MotionLi>
  )
}
