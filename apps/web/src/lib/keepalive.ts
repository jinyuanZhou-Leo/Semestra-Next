/**
 * The browser's budget for the bodies of a page's `keepalive` requests in flight, all together
 * (64 KiB in Chrome and the Fetch spec): a request that would go over it is refused outright.
 */
const BUDGET_BYTES = 64 * 1024

/** Bytes of the keepalive bodies this page has sent and not yet seen settle. */
let inFlight = 0

/**
 * Sends a request that has to outlive the page (on `pagehide`: a card's unsaved settings, a
 * completed to-do) with `keepalive` when its body fits in what is left of the page's budget, and
 * as an ordinary request otherwise, which the browser may cancel but does not refuse. `body` is
 * what goes out as JSON; it is measured in UTF-8 bytes (Chinese text is 3 bytes a character).
 * Every keepalive request of the app goes through here, so the budget is counted once.
 */
export function sendKeepalive<R>(
  body: unknown,
  send: (keepalive: boolean) => Promise<R>,
): Promise<R> {
  const bytes = new Blob([JSON.stringify(body)]).size
  if (inFlight + bytes > BUDGET_BYTES) return send(false)
  inFlight += bytes
  const release = () => {
    inFlight -= bytes
  }
  let sent: Promise<R>
  try {
    sent = send(true)
  } catch (error) {
    release()
    throw error
  }
  return sent.finally(release)
}
