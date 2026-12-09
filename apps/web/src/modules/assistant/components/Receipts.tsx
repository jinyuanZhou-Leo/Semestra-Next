import { Link } from '@tanstack/react-router'
import { AlertCircle, ArrowRight, Check, X } from 'lucide-react'
import type { ReactNode } from 'react'
import { useAllModules } from '@/app/registry'
import { errorMessage } from '@/lib/errors'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { capabilityTitle, fieldLabel, recordParts } from '../labels'
import type { Change } from '../stream'
import type { Step } from '../transcript'
import { changeText, proposalChanges, proposalLink } from './ProposalCard'

/** Rows past this many are counted, not listed: the step in the process has them all. */
const MOST = 5

/** Fields that name what a change made: its heading rather than one of its details. */
const NAMES = new Set(['title', 'name'])

/** One thing a change makes, changes or removes, in a line: what it is and its details. */
export type Summary = { key: string; heading: string; details: string[] }

/** What a change is about, from its card (or what it showed when it ran without one): each new
 * record its own row (a list of new sections), otherwise one row headed by its title or what it
 * is about. A delete names what it removes; the values it strikes through are not news. */
export function summarize(
  changes: readonly Change[],
  target: string,
  destructive: boolean,
  cardTitles: ReadonlyMap<string, string>,
): Summary[] {
  const text = (change: Change) => {
    const after = changeText(change, 'after', cardTitles)
    // A changed value says which field it is; a new record's values say what they are.
    return 'before' in change ? `${fieldLabel(change.field)} ${after}` : after
  }
  const lists = changes.filter((c) => c.shown?.after?.k === 'records')
  const rows = changes.filter(
    (c) => !lists.includes(c) && !(destructive && c.after === null && 'before' in c),
  )
  const named = rows.find((c) => NAMES.has(c.field) && !('before' in c))
  const out: Summary[] = []
  if (rows.length > 0 || lists.length === 0) {
    const details = rows.filter((c) => c !== named).map(text)
    if (named && target) details.push(target)
    out.push({
      key: 'one',
      heading: named ? changeText(named, 'after', cardTitles) : target,
      details,
    })
  }
  for (const list of lists) {
    const after = list.shown?.after
    const records = after?.k === 'records' ? after.records : []
    records.forEach((record, i) => {
      const parts = recordParts(record)
      out.push({
        key: `${list.field}:${i}`,
        heading: record.name || parts.shift() || '',
        details: target ? [...parts, target] : parts,
      })
    })
  }
  return out
}

/** The names of the cards modules add (a change's `card` field names one). */
export function useCardTitles(): Map<string, string> {
  const modules = useAllModules()
  return new Map(
    modules.flatMap((module) => (module.cards ?? []).map((card) => [card.id, card.title()])),
  )
}

type Receipt = Summary & { icon: ReactNode; label: string; link: string | null }

function receiptsOf(step: Step, cardTitles: ReadonlyMap<string, string>): Receipt[] {
  const proposal = step.proposal
  const name = capabilityTitle(step.name)
  const changes: readonly Change[] = proposal
    ? proposalChanges(proposal)
    : (step.display?.changes ?? [])
  const shownTarget = (proposal?.preview as { target?: unknown } | null | undefined)?.target
  const target =
    typeof shownTarget === 'string' ? shownTarget : (step.display?.target ?? []).join(' · ')
  let icon = <Check className="text-primary" />
  let label = m.assistant_receipt_done({ action: name })
  let reason: string | null = null
  if (step.status === 'rejected') {
    icon = <X className="text-muted-foreground" />
    label = m.assistant_receipt_rejected({ action: name })
    reason = m.assistant_receipt_rejected_detail()
  } else if (step.status === 'error') {
    icon = <AlertCircle className="text-destructive" />
    label = m.assistant_receipt_failed({ action: name })
    reason = step.errorCode ? errorMessage({ error: { code: step.errorCode } }) : null
  }
  let link: string | null = null
  if (step.status === 'done') {
    link = proposal ? proposalLink(proposal) : (step.display?.link?.to ?? null)
  }
  return summarize(changes, target, proposal?.effect === 'destructive', cardTitles).map(
    (summary) => ({
      ...summary,
      key: `${step.callId}:${summary.key}`,
      // Why it did not happen says more than what it would have set.
      details: reason ? [reason] : summary.details,
      icon,
      label,
      link,
    }),
  )
}

/**
 * Under the answer: what Sem changed, a row for each thing it added, changed or deleted, with a
 * link to where it is; and the changes the user declined or that failed, so that the answer
 * never reads as if they happened. Memory calls say so on their own lines (`Remembered`).
 */
export function Receipts({ steps }: { steps: readonly Step[] }) {
  const cardTitles = useCardTitles()
  const writes = steps.filter(
    (step) =>
      !step.memory &&
      (step.proposal
        ? step.status === 'done' || step.status === 'rejected' || step.status === 'error'
        : step.status === 'done' && step.changed),
  )
  if (writes.length === 0) return null
  const receipts = writes.flatMap((step) => receiptsOf(step, cardTitles))
  const shown = receipts.slice(0, MOST)
  const more = receipts.length - shown.length
  return (
    <section aria-label={m.assistant_receipts_label()} className="text-sm">
      <ul className="divide-y rounded-xl border">
        {shown.map((receipt) => (
          <li key={receipt.key} className="flex items-start gap-2.5 px-3 py-2">
            <span className="mt-0.5 shrink-0 [&>svg]:size-4" aria-hidden>
              {receipt.icon}
            </span>
            <div className="min-w-0 flex-1">
              <p className="wrap-anywhere">
                <span className="text-muted-foreground">{receipt.label}</span>
                {receipt.heading ? (
                  <span className="font-medium">{` ${receipt.heading}`}</span>
                ) : null}
              </p>
              {receipt.details.length > 0 ? (
                <p className="text-muted-foreground wrap-anywhere">{receipt.details.join(' · ')}</p>
              ) : null}
            </div>
            {receipt.link ? (
              <Button
                variant="link"
                size="sm"
                className="h-auto shrink-0 p-0"
                nativeButton={false}
                render={<Link to={receipt.link} />}
              >
                {m.assistant_proposal_open()}
                <ArrowRight aria-hidden />
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {more > 0 ? (
        <p className="mt-1.5 px-3 text-xs text-muted-foreground">
          {m.assistant_receipts_more({ count: more })}
        </p>
      ) : null}
    </section>
  )
}
