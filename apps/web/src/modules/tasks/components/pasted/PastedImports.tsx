import { Suspense, useEffect, useState } from 'react'
import { preload, preloadable } from '@/app/extensions'
import { isPastedText, pastedCard, pastedInScope, type PastedScope } from '@/modules/imports/pasted'
import { startingInScope, useStartingPastes } from '@/modules/imports/starting-paste'
import { useUnfinishedImports } from '@/modules/imports/unfinished'
import type { Shared } from './PastedBlocks'

// The review UI (and what it opens: the source preview) loads only once something was pasted.
const PastedView = preloadable(() => import('./PastedView'))
let viewLoaded = false

/** Starts loading the blocks; whoever can start a paste (the new to-do row) calls it ahead. */
export function preloadPastedView(): Promise<void> {
  return preload(PastedView).then(() => {
    viewLoaded = true
  })
}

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
  // The blocks (small: the source preview inside them loads on click) load as soon as a list or
  // card that can show them mounts, ahead of the unfinished imports arriving; they show once their
  // code is here, so they never push the rows below down a moment later.
  const [ready, setReady] = useState(viewLoaded)
  useEffect(() => {
    void preloadPastedView().then(() => setReady(true))
  }, [])
  const wanted = ids.length > 0 || starting.length > 0
  return {
    ids,
    starting,
    any: wanted && ready,
    close: (id: string) => setClosed([...closed, id]),
  }
}

export type PastedImportsState = ReturnType<typeof usePastedImports>

/** The blocks of `usePastedImports`, as list items; render it only where `state.any`. */
export function PastedImports(props: Shared & { state: PastedImportsState }) {
  return (
    <Suspense fallback={null}>
      <PastedView {...props} />
    </Suspense>
  )
}
