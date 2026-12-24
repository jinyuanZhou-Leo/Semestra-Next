import type { UseQueryResult } from '@tanstack/react-query'
import { Check } from 'lucide-react'
import type { ReactNode } from 'react'
import { RetryAlert } from '@/components/RetryAlert'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from '@/ui/item'
import { Skeleton } from '@/ui/skeleton'
import type { OnboardingNav } from '../types'

const COLUMN = 'mx-auto w-full max-w-2xl'

/**
 * What every onboarding step is drawn in (M02 §5.7): its content, then the buttons in the same
 * place on every step: "Back" on the left; on the right "Skip" where the step can be left out,
 * and its own button. A step still waiting for what it reads passes `reads` instead of content:
 * it shows a skeleton, or the error with "Try again", and can be left either way.
 */
export function StepFrame({
  nav,
  done = false,
  action,
  onBack,
  reads,
  wide = false,
  children,
}: {
  nav: OnboardingNav
  /** The step has nothing left to do: "Continue" instead of "Skip". */
  done?: boolean
  /** The step's own button (`type="submit"` when a form is around the frame). */
  action?: ReactNode
  /** Goes back within the step (the term's second page) rather than to the step before. */
  onBack?: () => void
  reads?: readonly UseQueryResult<unknown, unknown>[]
  /** The course table takes more room than the other steps' content. */
  wide?: boolean
  children?: ReactNode
}) {
  const back = onBack ?? nav.back
  const failed = reads?.filter((read) => read.isError) ?? []
  return (
    <>
      {children || reads ? (
        <div className={cn('flex flex-col gap-6', wide ? 'w-full' : COLUMN)}>
          {failed.length > 0 ? (
            <RetryAlert
              error={failed[0]!.error}
              title={m.common_load_failed()}
              onRetry={() => {
                for (const read of failed) void read.refetch()
              }}
            />
          ) : reads ? (
            <Skeleton className="h-40 w-full rounded-2xl" />
          ) : (
            children
          )}
        </div>
      ) : null}
      <div
        className={cn(
          COLUMN,
          'mt-auto flex items-center justify-between gap-2 border-t border-border pt-4',
        )}
      >
        {back ? (
          <Button type="button" variant="ghost" onClick={back}>
            {m.academics_wizard_back()}
          </Button>
        ) : (
          <span />
        )}
        <div className="flex min-w-0 items-center gap-2">
          {nav.skip && !done ? (
            <Button type="button" variant="ghost" onClick={nav.next}>
              {nav.skip}
            </Button>
          ) : null}
          {action}
          {done ? (
            <Button type="button" onClick={nav.next}>
              {m.academics_onboarding_continue()}
            </Button>
          ) : null}
        </div>
      </div>
    </>
  )
}

/** One line of the done step: what a step set up, with a check, or a way back to the step. */
export function SummaryRow({
  media,
  title,
  detail,
  done,
  onOpen,
}: {
  media: ReactNode
  title: string
  detail?: ReactNode
  done: boolean
  /** Goes to the step; offered while it has set nothing up. */
  onOpen: () => void
}) {
  return (
    <Item>
      <ItemMedia>{media}</ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle>{title}</ItemTitle>
        {detail ? <ItemDescription>{detail}</ItemDescription> : null}
      </ItemContent>
      <ItemActions>
        {done ? (
          <Check aria-label={m.academics_onboarding_set()} className="size-4 text-primary" />
        ) : (
          <Button
            variant="outline"
            size="sm"
            aria-label={m.academics_onboarding_set_up_named({ name: title })}
            onClick={onOpen}
          >
            {m.academics_onboarding_set_up()}
          </Button>
        )}
      </ItemActions>
    </Item>
  )
}

/** The icon tile a summary row of a step without a logo shows. */
export function SummaryIcon({ icon: Icon }: { icon: typeof Check }) {
  return (
    <div className="flex size-8 items-center justify-center rounded-lg bg-muted">
      <Icon aria-hidden className="size-4" />
    </div>
  )
}
