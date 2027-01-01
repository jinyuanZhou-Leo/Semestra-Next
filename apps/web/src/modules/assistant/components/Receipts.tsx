import { Link } from '@tanstack/react-router'
import { AlertCircle, ArrowRight, Check, X } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { useAllModules } from '@/app/registry'
import { errorMessage } from '@/lib/errors'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { capabilityTitle, fieldLabel, recordParts } from '../labels'
import type { Change } from '../stream'
import type { Step } from '../transcript'
import { changeText, proposalChanges, proposalLink } from './ProposalCard'

/** Rows shown before the rest are folded behind "N more". */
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
    const heading = named ? changeText(named, 'after', cardTitles) : target
    const details = rows.filter((c) => c !== named).map(text)
    // What it is about, unless that is its own name (what a change made, named after it ran).
    if (target && target !== heading) details.push(target)
    out.push({ key: 'one', heading, details })
  }
  for (const list of lists) {
    const after = list.shown?.after
    const records = after?.k === 'records' ? after.records : []
    records.forEach((record, i) => {
      const parts = recordParts(record)
      const heading = record.name || parts.shift() || ''
      out.push({
        key: `${list.field}:${i}`,
        heading,
        details: target && target !== heading ? [...parts, target] : parts,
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

type Receipt = Summary & {
  icon: ReactNode
  /** Said to screen readers in place of the icon. */
  status: string
  link: string | null
}

function receiptsOf(step: Step, cardTitles: ReadonlyMap<string, string>): Receipt[] {
  const proposal = step.proposal
  const name = capabilityTitle(step.name)
  const changes: readonly Change[] = proposal
    ? proposalChanges(proposal)
    : (step.display?.changes ?? [])
  const shownTarget = (proposal?.preview as { target?: unknown } | null | undefined)?.target
  const target =
    typeof shownTarget === 'string' ? shownTarget : (step.display?.target ?? []).join(' · ')
  // The icon says how it went; the second line says what kind of change it was and, when it
  // did not happen, why.
  let icon = <Check className="text-primary" />
  let status = m.assistant_receipt_done()
  let outcome: string | null = null
  if (step.status === 'rejected') {
    icon = <X className="text-muted-foreground" />
    status = m.assistant_receipt_rejected()
    outcome = status
  } else if (step.status === 'error') {
    icon = <AlertCircle className="text-destructive" />
    status = m.assistant_receipt_failed()
    outcome = step.errorCode
      ? m.assistant_receipt_failed_because({
          reason: errorMessage({
            error: { code: step.errorCode, params: step.display?.error_params ?? {} },
          }),
        })
      : status
  }
  let link: string | null = null
  if (step.status === 'done') {
    link = proposal ? proposalLink(proposal) : (step.display?.link?.to ?? null)
  }
  return summarize(changes, target, proposal?.effect === 'destructive', cardTitles).map(
    (summary) => {
      // Without a name of its own, the kind of change is the row's name.
      const heading = summary.heading || name
      const kind = summary.heading ? [name] : []
      return {
        key: `${step.callId}:${summary.key}`,
        heading,
        // What it would have set matters less than why it did not happen.
        details: outcome ? [...kind, outcome] : [...kind, ...summary.details],
        icon,
        status,
        link,
      }
    },
  )
}

/** A change the answer owns up to: one that went through, or one that was asked for and did
 * not (declined on its card, or failed). Memory calls say so on their own lines. */
function shownStep(step: Step): boolean {
  if (!step.write || step.memory) return false
  return step.status === 'done' || step.status === 'rejected' || step.status === 'error'
}

/**
 * Under the answer: what Sem changed, a row for each thing it added, changed or deleted, with a
 * link to where it is; and the changes the user declined or that failed, so that the answer
 * never reads as if they happened. Past a few rows the rest are behind "N more".
 */
export function Receipts({ steps }: { steps: readonly Step[] }) {
  const cardTitles = useCardTitles()
  const [all, setAll] = useState(false)
  const writes = steps.filter(shownStep)
  if (writes.length === 0) return null
  const receipts = writes.flatMap((step) => receiptsOf(step, cardTitles))
  const shown = all ? receipts : receipts.slice(0, MOST)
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
              <p className="font-medium wrap-anywhere">
                <span className="sr-only">{`${receipt.status}: `}</span>
                {receipt.heading}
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
        <Button
          variant="link"
          size="sm"
          className="mt-1 h-auto px-3 py-0 text-xs text-muted-foreground"
          onClick={() => setAll(true)}
        >
          {m.assistant_receipts_more({ count: more })}
        </Button>
      ) : null}
    </section>
  )
}
