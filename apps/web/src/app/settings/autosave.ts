import { type QueryKey, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { cacheChange, patchCached } from '../optimistic'
import { type SaveStatus, useReportSectionStatus } from './status'

const SAVED_VISIBLE_MS = 2000

type Options<P> = {
  /** Sends one merged patch. A rejection puts the patch back and shows "Retry". */
  save: (patch: P) => Promise<unknown>
  /**
   * The query whose object the controls start from, when `save` changes fields of that object. It
   * takes each change as it is made, so the section opened again while a save is still out starts
   * from the change: started from the value before it, the next edit would send that back. `save`
   * writes the answer into it; after a failure it is read again.
   */
  cached?: QueryKey
  /** Wait after the last change before saving (M11 §5.1: 600 ms for typing). */
  delay?: number
}

/**
 * Debounced auto-save (M11 §5.1). `queue(patch)` merges changes; one request goes out after
 * `delay` of quiet, never two at once. Pending changes are flushed when the component unmounts
 * and when the page is hidden, so leaving the page does not lose them.
 */
export function useAutosave<P extends Record<string, unknown>>({
  save,
  cached,
  delay = 600,
}: Options<P>) {
  const queryClient = useQueryClient()
  const report = useReportSectionStatus()
  const [status, setStatusState] = useState<SaveStatus>('idle')
  const show = (patch: Partial<P>) => {
    if (!cached) return
    void patchCached(queryClient, [
      cacheChange<object>({ queryKey: cached, exact: true }, (data) => ({ ...data, ...patch })),
    ])
  }
  const readAgain = () => {
    if (cached) void queryClient.invalidateQueries({ queryKey: cached, exact: true })
  }
  const state = useRef({
    pending: {} as Partial<P>,
    timer: undefined as ReturnType<typeof setTimeout> | undefined,
    fade: undefined as ReturnType<typeof setTimeout> | undefined,
    /** The run that is sending patches now; it keeps going until nothing is pending. */
    active: null as Promise<boolean> | null,
    save,
    show,
    readAgain,
    report,
  })
  // Always call the latest closures, from timers that outlive a render.
  useEffect(() => {
    state.current.save = save
    state.current.show = show
    state.current.readAgain = readAgain
    state.current.report = report
  })

  const setStatus = (next: SaveStatus) => {
    setStatusState(next)
    state.current.report({ status: next, retry: next === 'error' ? () => void run() : undefined })
  }

  async function drain(): Promise<boolean> {
    const s = state.current
    clearTimeout(s.fade)
    while (Object.keys(s.pending).length > 0) {
      const patch = s.pending
      s.pending = {}
      setStatus('saving')
      // Again: the answer to an earlier save, or the refetch after a failed one, replaced it.
      s.show(patch)
      try {
        await s.save(patch as P)
      } catch {
        // Newer edits of the same field win over the failed value.
        s.pending = { ...patch, ...s.pending }
        s.readAgain()
        setStatus('error')
        return false
      }
    }
    setStatus('saved')
    s.fade = setTimeout(() => setStatus('idle'), SAVED_VISIBLE_MS)
    return true
  }

  /**
   * Sends what is pending, one request at a time; resolves when nothing is left (true) or a save
   * failed and its changes wait for "Retry" (false).
   */
  function run(): Promise<boolean> {
    const s = state.current
    clearTimeout(s.timer)
    s.timer = undefined
    // A run that is already sending also sends whatever was queued since.
    if (s.active) return s.active
    if (Object.keys(s.pending).length === 0) return Promise.resolve(true)
    const active = drain().finally(() => {
      s.active = null
    })
    s.active = active
    return active
  }

  /**
   * Drops changes to these keys that have not been sent, e.g. a value replaced by a reset. With
   * nothing left to send, a failed save and its "Retry" go with them. Returns how to queue them
   * again, for when what was to replace them fails.
   */
  function discard(keys: readonly string[]): () => void {
    const s = state.current
    const entries = Object.entries(s.pending)
    const dropped = entries.filter(([key]) => keys.includes(key))
    s.pending = Object.fromEntries(entries.filter(([key]) => !keys.includes(key))) as Partial<P>
    if (dropped.length === 0) return () => {}
    // A run that is sending reports its own outcome.
    if (!s.active && dropped.length === entries.length) setStatus('idle')
    return () => queue(Object.fromEntries(dropped) as Partial<P>)
  }

  function queue(patch: Partial<P>) {
    const s = state.current
    s.pending = { ...s.pending, ...patch }
    s.show(patch)
    clearTimeout(s.timer)
    s.timer = setTimeout(() => void run(), delay)
  }

  useEffect(() => {
    const s = state.current
    const onHide = () => void run()
    window.addEventListener('pagehide', onHide)
    return () => {
      window.removeEventListener('pagehide', onHide)
      clearTimeout(s.fade)
      void run()
    }
  }, [])

  return { queue, flush: run, discard, status }
}
