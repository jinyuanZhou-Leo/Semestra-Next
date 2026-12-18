import { useLocation, useRouter } from '@tanstack/react-router'
import { type RefObject, useEffect, useLayoutEffect, useRef } from 'react'

/** How long a position being restored waits for the page to grow tall enough. */
export const RESTORE_MS = 1500

/** How many history entries' positions are kept: the oldest are forgotten first. */
export const MAX_REMEMBERED = 50

/** Notes where an entry was left, newest last, forgetting the oldest beyond `MAX_REMEMBERED`. */
export function remember(positions: Map<string, number>, key: string, top: number) {
  positions.delete(key)
  positions.set(key, top)
  for (const oldest of positions.keys()) {
    if (positions.size <= MAX_REMEMBERED) break
    positions.delete(oldest)
  }
}

/** What the user does to take the scroll into their own hands: restoring stops there. */
const USER_SCROLL = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const

/**
 * Sets `scrollTop` to `target`, and keeps setting it each frame until the page is tall enough to
 * hold it (a page may show a short skeleton first), `RESTORE_MS` pass, or the user scrolls on
 * their own. Returns the function that stops it.
 */
function scrollTo(scroller: HTMLElement, target: number): () => void {
  scroller.scrollTop = target
  if (target <= 0 || Math.abs(scroller.scrollTop - target) < 1) return () => {}
  const started = performance.now()
  let frame = 0
  const stop = () => {
    cancelAnimationFrame(frame)
    for (const type of USER_SCROLL) scroller.removeEventListener(type, stop)
  }
  const step = () => {
    scroller.scrollTop = target
    if (Math.abs(scroller.scrollTop - target) < 1 || performance.now() - started > RESTORE_MS) {
      stop()
    } else {
      frame = requestAnimationFrame(step)
    }
  }
  for (const type of USER_SCROLL) scroller.addEventListener(type, stop, { passive: true })
  frame = requestAnimationFrame(step)
  return stop
}

type Memory = {
  /** Scroll position of each history entry we have left (by the router's entry key). */
  positions: Map<string, number>
  /** The entry on screen, and its path. */
  key: string | undefined
  pathname: string | undefined
  /** How the navigation that is under way happens (`PUSH`, `BACK`, …), told by the history. */
  action: string | undefined
  stop: () => void
}

function remembered(ref: RefObject<Memory | null>): Memory {
  ref.current ??= {
    positions: new Map(),
    key: undefined,
    pathname: undefined,
    action: undefined,
    stop: () => {},
  }
  return ref.current
}

/**
 * The app shell's scroller keeps its place across pages (the window never scrolls), so a page
 * would open wherever the last one was left, or at the top by accident when its content is
 * shorter. Rules: a new page (path change) opens at the top; Back and Forward restore where that
 * history entry was left; a change of only the search or the hash (`?settings=`, `?file=`, `#…`)
 * never moves it. Not the router's `scrollRestoration` (M02 §5.5 says why): it restores once, as
 * the page renders, and does not wait for a page that is still a short skeleton to grow.
 */
export function useScrollRestoration(scroller: RefObject<HTMLElement | null>) {
  const router = useRouter()
  const pathname = useLocation({ select: (location) => location.pathname })
  const hash = useLocation({ select: (location) => location.hash })
  const key = useLocation({ select: (location) => location.state.__TSR_key })
  const memoryRef = useRef<Memory | null>(null)

  // Before the page changes, the old one is still on screen: this is where its position is read.
  useEffect(
    () =>
      router.history.subscribe(({ action }) => {
        const memory = remembered(memoryRef)
        const element = scroller.current
        if (element && memory.key !== undefined) {
          remember(memory.positions, memory.key, element.scrollTop)
        }
        memory.action = action.type
      }),
    [router, scroller],
  )

  useLayoutEffect(() => {
    const memory = remembered(memoryRef)
    const element = scroller.current
    const action = memory.action
    const unchanged = memory.pathname === undefined || memory.pathname === pathname
    memory.action = undefined
    memory.key = key
    memory.pathname = pathname
    if (!element || key === undefined) return
    if (unchanged) {
      // The first render, or only the search or hash changed: the page stays where it is.
      remember(memory.positions, key, element.scrollTop)
      return
    }
    memory.stop()
    const back = action === 'BACK' || action === 'FORWARD' || action === 'GO'
    memory.stop = scrollTo(element, back ? (memory.positions.get(key) ?? 0) : 0)
    // A new page with a `#place` opens at the top, then shows that place if the page has it
    // (the page's content may not be there yet: then it stays at the top).
    if (hash && !back) document.getElementById(hash)?.scrollIntoView()
  }, [scroller, pathname, hash, key])

  useEffect(() => () => remembered(memoryRef).stop(), [])
}
