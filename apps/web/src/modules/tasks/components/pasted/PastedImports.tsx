import { useLocation, useNavigate } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import {
  isPastedText,
  pastedAnchor,
  pastedCard,
  pastedInScope,
  type PastedScope,
} from '@/modules/imports/pasted'
import { useImportSession } from '@/modules/imports/queries'
import { startingInScope, useStartingPastes } from '@/modules/imports/starting-paste'
import { isReading } from '@/modules/imports/status'
import { useUnfinishedImports } from '@/modules/imports/unfinished'
import { m } from '@/paraglide/messages'
import { TaskListPresence } from '../presence'
import { Ended, Failed, Reading, type Shared, StartingBlock } from './PastedBlocks'
import { Review } from './PastedReview'

/**
 * Text pasted into a new to-do, read for its dates and reviewed where it was pasted (M05 §5.1,
 * M08 §4.4): at the end of the list, each import a block that goes from reading to its drafts and
 * then to the to-dos it added, in the list itself. The unfinished imports on the server are the source:
 * a page shows those of its scope (a term's, its courses' too) in every list, a board card those
 * pasted in it (kept with the import).
 * A block whose to-dos were added closes up; one that found nothing new stays as a line until
 * closed or the page is left.
 */
export function usePastedImports({
  programId,
  scope,
  origin,
}: {
  programId: string
  scope: PastedScope
  /** A board card: only the texts pasted in it. */
  origin?: string
}) {
  const list = useUnfinishedImports(programId).data?.items ?? []
  const starting = useStartingPastes().filter((entry) =>
    origin ? entry.origin === origin : startingInScope(entry, scope),
  )
  const found = list
    .filter(
      (session) =>
        isPastedText(session) &&
        (origin ? pastedCard(session) === origin : pastedInScope(session, scope)),
    )
    .map((session) => session.id)
    .reverse() // oldest first, the newest last where it was pasted
  // Every import shown here stays until it is closed: one added or found to have nothing new
  // leaves the server's list, and stays in its place until it closes.
  const [shown, setShown] = useState<readonly string[]>([])
  const added = found.filter((id) => !shown.includes(id))
  if (added.length > 0) setShown([...shown, ...added])
  const [closed, setClosed] = useState<readonly string[]>([])
  const ids = [...shown, ...added].filter((id) => !closed.includes(id))
  return {
    ids,
    starting,
    any: ids.length > 0 || starting.length > 0,
    close: (id: string) => setClosed([...closed, id]),
  }
}

export type PastedImportsState = ReturnType<typeof usePastedImports>

/** The blocks of `usePastedImports`, as list items. */
export function PastedImports({ state, ...shared }: Shared & { state: PastedImportsState }) {
  return (
    <>
      {/* A block closes up as it goes, so the rows below slide instead of jumping. */}
      <TaskListPresence>
        {state.ids.map((id) => (
          <PastedImport key={id} sessionId={id} onClose={() => state.close(id)} {...shared} />
        ))}
      </TaskListPresence>
      {state.starting.map((entry) => (
        <StartingBlock key={entry.key} entry={entry} compact={shared.compact} />
      ))}
    </>
  )
}

function PastedImport({
  sessionId,
  onClose,
  ...shared
}: Shared & {
  sessionId: string
  onClose: () => void
}) {
  const session = useImportSession(sessionId).data
  const { hash } = useLocation()
  const anchor = pastedAnchor(sessionId)
  const loaded = session !== undefined
  const navigate = useNavigate()
  // Come to from the status line: scrolled to, and marked for a moment so the eye finds it. The
  // link's hash is then taken off, so the block is not come to again when it remounts, and the
  // same link works again from this page.
  useEffect(() => {
    const block = loaded && hash === anchor ? document.getElementById(anchor) : null
    if (!block) return
    block.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    // Outlives this effect (the hash goes at once): the mark comes off when its animation ends.
    block.setAttribute('data-arrived', '')
    const done = (event: AnimationEvent) => {
      if (event.target !== block) return
      block.removeAttribute('data-arrived')
      block.removeEventListener('animationend', done)
    }
    block.addEventListener('animationend', done)
    void navigate({ to: '.', search: true, params: true, hash: '', replace: true })
  }, [loaded, hash, anchor, navigate])
  if (!session || session.status === 'discarded') return null
  const props = { session, anchor, onClose, ...shared }
  if (isReading(session)) return <Reading {...props} />
  if (session.status === 'failed') return <Failed {...props} />
  if (session.status === 'up_to_date') {
    return <Ended {...props} text={m.tasks_pasted_up_to_date()} />
  }
  // Added: its to-dos are in the list now and the block closed, with nothing left in its place
  // (another place showing the same import shows nothing either).
  const failed = session.items.filter((item) => item.result?.error_code)
  if (session.status === 'committed' && failed.length === 0) return null
  return <Review {...props} />
}
