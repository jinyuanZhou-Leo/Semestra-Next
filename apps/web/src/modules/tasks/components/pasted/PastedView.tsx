import { useLocation, useNavigate } from '@tanstack/react-router'
import { useEffect } from 'react'
import { pastedAnchor } from '@/modules/imports/pasted'
import { useImportSession } from '@/modules/imports/queries'
import { isReading } from '@/modules/imports/status'
import { m } from '@/paraglide/messages'
import { TaskListPresence } from '../presence'
import { Ended, Failed, Reading, type Shared, StartingBlock } from './PastedBlocks'
import type { PastedImportsState } from './PastedImports'
import { Review } from './PastedReview'

/** The blocks of `usePastedImports`, as list items. */
export default function PastedView({ state, ...shared }: Shared & { state: PastedImportsState }) {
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
