import { useEffect, useEffectEvent, useState } from 'react'

/**
 * The last `value` whose `load` finished (M11 §5.2): while another `key` is loading, the previous
 * value stays, so the pane changes once, when its code and data are in. A new `key` restarts the
 * load; `undefined` waits. Settings uses it for the group in the pane and for the results of a
 * search, so both follow the same rule.
 */
export function useReadyValue<T>(
  key: string | undefined,
  value: T,
  load: () => Promise<void>,
): { key: string; value: T } | undefined {
  const [ready, setReady] = useState<{ key: string; value: T }>()
  const start = useEffectEvent((wanted: string) => {
    let live = true
    void load().then(() => {
      if (live) setReady({ key: wanted, value })
    })
    return () => {
      live = false
    }
  })
  useEffect(() => (key === undefined ? undefined : start(key)), [key])
  return ready
}
