import { academicsTermCheck, type TermCheckResult } from '@semestra/api-client'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { TriangleAlert } from 'lucide-react'
import { useEffect, useState } from 'react'
import { m } from '@/paraglide/messages'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/ui/alert-dialog'

/**
 * A term that overlaps another or has its name (M02 §3): allowed, so never an error, but said
 * while the dates and name are edited, and asked about once more on saving. The rule is the
 * API's (`academics.term.check`), the same one Sem's confirmation cards show.
 */

export type TermClash = TermCheckResult['clashes'][number]

type Wanted = { name: string; start: string; end: string; termId?: string }

/** Checks the term as it would be saved (`termId`: the term being edited, left out of it). */
export async function checkTermClashes(programId: string, wanted: Wanted): Promise<TermClash[]> {
  if (!wanted.start || !wanted.end || wanted.end < wanted.start) return []
  const { data } = await academicsTermCheck({
    path: { program_id: programId },
    body: {
      name: wanted.name.trim(),
      start_date: wanted.start,
      end_date: wanted.end,
      term_id: wanted.termId ?? null,
    },
    throwOnError: true,
  })
  return data.clashes
}

const CHECK_DELAY_MS = 300

/** The clashes of what is being typed, checked once the typing pauses. */
export function useTermClashes(programId: string, wanted: Wanted): TermClash[] {
  const [settled, setSettled] = useState(wanted)
  const same =
    settled.name === wanted.name &&
    settled.start === wanted.start &&
    settled.end === wanted.end &&
    settled.termId === wanted.termId
  useEffect(() => {
    if (same) return
    const timer = setTimeout(() => setSettled(wanted), CHECK_DELAY_MS)
    return () => clearTimeout(timer)
  })
  const check = useQuery({
    queryKey: ['academics', 'term-check', programId, settled],
    queryFn: () => checkTermClashes(programId, settled),
    enabled: Boolean(settled.start && settled.end),
    placeholderData: keepPreviousData,
    staleTime: 0,
  })
  return settled.start && settled.end ? (check.data ?? []) : []
}

export function clashText(clash: TermClash): string {
  return clash.kind === 'overlap'
    ? m.academics_term_clash_overlap({ name: clash.term_name })
    : m.academics_term_clash_same_name({ name: clash.term_name })
}

/** One line per clash under the dates; nothing when there are none. */
export function TermClashHint({ clashes, id }: { clashes: readonly TermClash[]; id?: string }) {
  if (clashes.length === 0) return null
  return (
    <ul id={id} className="space-y-1 text-sm text-muted-foreground">
      {clashes.map((clash) => (
        <li key={`${clash.kind}-${clash.term_id}`} className="flex items-start gap-1.5">
          <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
          <span>{clashText(clash)}</span>
        </li>
      ))}
    </ul>
  )
}

/** "Create this term anyway?" when saving a term that still clashes. */
export function TermClashConfirm({
  clashes,
  open,
  title,
  action,
  onOpenChange,
  onConfirm,
}: {
  clashes: readonly TermClash[]
  open: boolean
  title: string
  /** The button that goes ahead ("Create anyway", "Save anyway"). */
  action: string
  onOpenChange: (open: boolean) => void
  onConfirm: () => void
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription render={<div />}>
            <ul className="list-disc space-y-1 pl-5">
              {clashes.map((clash) => (
                <li key={`${clash.kind}-${clash.term_id}`}>{clashText(clash)}</li>
              ))}
            </ul>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{m.academics_term_clash_back()}</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>{action}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
