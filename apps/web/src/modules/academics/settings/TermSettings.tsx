import type { BreakIn, Term, TermUpdateInputBody } from '@semestra/api-client'
import {
  academicsTermGetOptions,
  academicsTermUpdateMutation,
} from '@semestra/api-client/react-query'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import type { SettingsSectionProps } from '@/app/extensions'
import { markUpToDate, requestIdOf, withRequestId } from '@/app/own-requests'
import { ActionRow, SettingRow, SettingsGroup, TextRow, useAutosave } from '@/app/settings'
import { AsyncBoundary } from '@/components/AsyncBoundary'
import { toastError } from '@/lib/errors'
import { m } from '@/paraglide/messages'
import { Switch } from '@/ui/switch'
import { BreaksTable, completeBreaks } from '../components/BreaksTable'
import { DateRangeField } from '../components/DateRangeField'
import { DeleteTermDialog } from '../components/DeleteTermDialog'
import {
  checkTermClashes,
  type TermClash,
  TermClashConfirm,
  TermClashHint,
  useTermClashes,
} from '../components/TermClashes'
import { invalidateTermChange } from '../queries'

/** A break in the form, with the value of it that was last saved (none for a row never finished). */
type BreakRow = BreakIn & { saved?: BreakIn }

const savedBreaks = (rows: readonly BreakRow[]) => rows.flatMap((row) => row.saved ?? [])

/** Term "basics" (M02 §5.4): name, dates, breaks, week numbering; delete with a preview. */
export function TermBasicsSection({ scope }: SettingsSectionProps) {
  const termId = scope?.kind === 'term' ? scope.termId : ''
  const term = useQuery(academicsTermGetOptions({ path: { term_id: termId } }))
  return <AsyncBoundary query={term}>{(t) => <TermBasics key={t.id} term={t} />}</AsyncBoundary>
}

function TermBasics({ term }: { term: Term }) {
  const queryClient = useQueryClient()
  // The answer is the term: written into its query here. The rest of what the change shows
  // here (the term list, and with new dates its weeks and courses) is refetched at once
  // (`invalidateTermChange`, M00 §4.7); its echo then refetches only what other modules show of
  // it (with new dates, the calendar, grades and to-dos), as `academics.term.updated` lists the
  // fields that changed.
  const update = useMutation({
    ...withRequestId(academicsTermUpdateMutation()),
    onSuccess: (saved, variables) => {
      const { queryKey } = academicsTermGetOptions({ path: { term_id: saved.id } })
      queryClient.setQueryData(queryKey, saved)
      markUpToDate(queryClient, requestIdOf(variables), { queryKey, exact: true })
      void invalidateTermChange(queryClient, saved, Object.keys(variables.body))
    },
  })
  const { queue } = useAutosave<TermUpdateInputBody>({
    cached: academicsTermGetOptions({ path: { term_id: term.id } }).queryKey,
    save: async (body) => {
      try {
        await update.mutateAsync({ path: { term_id: term.id }, body })
      } catch (error) {
        toastError(error)
        throw error
      }
    },
  })
  const [name, setName] = useState(term.name)
  const [start, setStart] = useState(term.start_date)
  const [end, setEnd] = useState(term.end_date)
  const [breaks, setBreaks] = useState<BreakRow[]>(() =>
    term.breaks.map((b) => ({ ...b, saved: b })),
  )
  const [countBreakWeeks, setCountBreakWeeks] = useState(term.count_break_weeks)
  // New dates that clash with another term, waiting for "Save anyway" (M02 §3).
  const [asking, setAsking] = useState<{
    start: string
    end: string
    clashes: TermClash[]
  } | null>(null)
  const clashes = useTermClashes(term.program_id, { name, start, end, termId: term.id })
  const key = (c: TermClash) => `${c.kind}-${c.term_id}`

  const setDates = async (nextStart: string, nextEnd: string) => {
    const before = new Set(clashes.map(key))
    const after = await checkTermClashes(term.program_id, {
      name,
      start: nextStart,
      end: nextEnd,
      termId: term.id,
    }).catch(() => [])
    // Only what the change brings asks: a term that already overlapped another does not ask
    // again each time its dates move.
    if (after.some((c) => !before.has(key(c)))) {
      setAsking({ start: nextStart, end: nextEnd, clashes: after })
      return
    }
    saveDates(nextStart, nextEnd)
  }
  const saveDates = (nextStart: string, nextEnd: string) => {
    setStart(nextStart)
    setEnd(nextEnd)
    queue({ start_date: nextStart, end_date: nextEnd })
  }

  return (
    <>
      <SettingsGroup>
        <TextRow
          searchId="name"
          label={m.academics_term_name()}
          value={term.name}
          required
          onChange={(next) => {
            // Saved as it is typed (a dialog would interrupt the typing): a name another term
            // has is said under the dates, like an overlap.
            setName(next)
            queue({ name: next })
          }}
        />
        <SettingRow searchId="dates" label={m.academics_term_dates()}>
          {(labelId) => (
            <DateRangeField
              labelledBy={labelId}
              className="w-80"
              start={start}
              end={end}
              weeks
              holidays={completeBreaks(breaks).map((b) => ({
                start: b.start_date,
                end: b.end_date,
              }))}
              describedBy={clashes.length > 0 ? `${term.id}-clashes` : undefined}
              onChange={(nextStart, nextEnd) => {
                if (nextStart && nextEnd) void setDates(nextStart, nextEnd)
              }}
            />
          )}
        </SettingRow>
        <SettingRow
          searchId="count-break-weeks"
          label={m.academics_term_count_break_weeks()}
          description={m.academics_term_count_break_weeks_hint()}
        >
          {(labelId) => (
            <Switch
              aria-labelledby={labelId}
              checked={countBreakWeeks}
              onCheckedChange={(on) => {
                setCountBreakWeeks(on)
                queue({ count_break_weeks: on })
              }}
            />
          )}
        </SettingRow>
      </SettingsGroup>
      {clashes.length > 0 ? (
        <div className="-mt-2 px-4">
          <TermClashHint id={`${term.id}-clashes`} clashes={clashes} />
        </div>
      ) : null}
      <TermClashConfirm
        clashes={asking?.clashes ?? []}
        open={asking !== null}
        title={m.academics_term_clash_save_title()}
        action={m.academics_term_clash_save()}
        onOpenChange={(shown) => !shown && setAsking(null)}
        onConfirm={() => {
          if (asking) saveDates(asking.start, asking.end)
          setAsking(null)
        }}
      />
      <BreaksTable
        value={breaks}
        min={start}
        max={end}
        onChange={(next) => {
          // A finished row is saved as it is; an unfinished one keeps what was last saved of it.
          const rows = next.map(({ saved, ...value }: BreakRow): BreakRow => ({
            ...value,
            saved: completeBreaks([value]).length > 0 ? value : saved,
          }))
          setBreaks(rows)
          const payload = savedBreaks(rows)
          if (JSON.stringify(payload) !== JSON.stringify(savedBreaks(breaks))) {
            queue({ breaks: payload })
          }
        }}
      />
    </>
  )
}

/** Delete the term, at the end of its general settings. */
export function TermDangerSection({ scope }: SettingsSectionProps) {
  const termId = scope?.kind === 'term' ? scope.termId : ''
  const term = useQuery(academicsTermGetOptions({ path: { term_id: termId } }))
  return <AsyncBoundary query={term}>{(t) => <TermDanger key={t.id} term={t} />}</AsyncBoundary>
}

function TermDanger({ term }: { term: Term }) {
  const [deleting, setDeleting] = useState(false)
  return (
    <>
      <SettingsGroup>
        <ActionRow searchId="delete" destructive onClick={() => setDeleting(true)}>
          {m.academics_term_delete()}
        </ActionRow>
      </SettingsGroup>
      <DeleteTermDialog term={term} open={deleting} onOpenChange={setDeleting} />
    </>
  )
}
