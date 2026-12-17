/**
 * How long the app holds a screen or a decision for something it would rather have first before
 * going on without it: IndexedDB and the copies kept in it, a settings group's code and data, a
 * page's cards, a card's extra rows, a status panel's data, settings search's reads. Local or over
 * the network, one cap for every such wait, so a slow device or network behaves the same
 * everywhere; what arrives later still shows (a skeleton, a spinner, the section heading). Each
 * wait goes through `atMost`, so none can hold on longer. The kept copies' store also uses it to
 * decide whether this visit goes without IndexedDB (`kept-store.ts`): keep that in mind when
 * changing it.
 */
export const SHORT_WAIT_MS = 1000

/** A moment `SHORT_WAIT_MS` from when it was made, for several waits that share one cap. */
export type Deadline = {
  /** Resolves when the moment comes. */
  passed: Promise<void>
  /** Stops the timer once nothing waits on it any more. */
  cancel: () => void
}

export function shortDeadline(): Deadline {
  let timer: ReturnType<typeof setTimeout> | undefined
  const passed = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, SHORT_WAIT_MS)
  })
  return { passed, cancel: () => clearTimeout(timer) }
}

/**
 * Waits for `promise` `SHORT_WAIT_MS` at most, or until `deadline` when one is given (a chain of
 * waits that has to end within one cap as a whole): its value, or `otherwise` when it fails or is
 * late. It goes on in the background either way.
 */
export function atMost(promise: PromiseLike<unknown>): Promise<void>
export function atMost<T>(promise: PromiseLike<T>, otherwise: T, deadline?: Deadline): Promise<T>
export function atMost<T>(
  promise: PromiseLike<T>,
  otherwise?: T,
  deadline?: Deadline,
): Promise<T | undefined> {
  const until = deadline ?? shortDeadline()
  return Promise.race([
    Promise.resolve(promise).then(
      (value) => value,
      () => otherwise,
    ),
    until.passed.then(() => otherwise),
  ]).then((answer) => {
    if (!deadline) until.cancel()
    return answer
  })
}
