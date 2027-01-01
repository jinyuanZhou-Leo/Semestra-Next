import { layoutsCardGetSettingsOptions } from '@semestra/api-client/react-query'
import { useQuery } from '@tanstack/react-query'
import { Timer } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { toApiError } from '@/app/api'
import type { StatusItem } from '@/app/extensions'
import { useUiPref } from '@/app/ui-pref'
import { useNow } from '@/hooks/use-now'
import { m } from '@/paraglide/messages'
import {
  ACTIVE_KEY,
  type ActiveTimer,
  finishPhase,
  modeLabel,
  stateKey,
  useRecordSession,
} from './usePomodoro'
import { INITIAL_STATE, type TimerState, formatClock, isFinished } from './timer'

/**
 * The sidebar status line `pomodoro.running` (M14 §3): mode and time left of the timer that was
 * started last, from anywhere in the app; none while no timer is running or paused.
 */
export function usePomodoroStatus(): StatusItem | null {
  const [active, setActive, activeLoaded] = useUiPref<ActiveTimer | null>(ACTIVE_KEY, null)
  const [state, setState, stateLoaded] = useUiPref<TimerState>(
    stateKey(active?.instanceId ?? 'none'),
    INITIAL_STATE,
  )
  const { mutate: recordSession } = useRecordSession()
  // The timer outlives its card: one removed (here, on another device or by Sem) would stay in the
  // sidebar with nothing left to end it.
  const card = useQuery({
    ...layoutsCardGetSettingsOptions({ path: { instance_id: active?.instanceId ?? '' } }),
    enabled: active !== null && activeLoaded,
    retry: false,
  })
  const removed = active !== null && card.isError && toApiError(card.error).status === 404
  useEffect(() => {
    if (removed) setActive(null)
  }, [removed, setActive])
  const running = state.status === 'running'
  const now = useNow(1000, () => running)

  // The status line stays mounted on every page, so it also ends a phase that runs out while the
  // card is not on screen (the card handles it itself when it is; each end is handled once).
  // Only a timer the server says is running: the one kept from the last visit may have been
  // reset or ended on another device since.
  const latest = useRef({ active, state })
  useEffect(() => {
    latest.current = { active, state }
  })
  // Not before the card has been looked for: a phase of a removed one has nothing to record to.
  const watching =
    running &&
    active?.runtime !== undefined &&
    activeLoaded &&
    stateLoaded &&
    !card.isPending &&
    !removed
  useEffect(() => {
    if (!watching || state.endsAt === null) return
    const check = () => {
      const { active: a, state: s } = latest.current
      const t = Date.now()
      if (!a?.runtime || !isFinished(s, t)) return
      finishPhase({
        instanceId: a.instanceId,
        path: a.path,
        state: s,
        now: t,
        runtime: a.runtime,
        active: a,
        setState,
        setActive,
        record: (body) => recordSession({ body }),
      })
    }
    check()
    const timer = window.setInterval(check, 1000)
    return () => window.clearInterval(timer)
  }, [watching, state.endsAt, setState, setActive, recordSession])

  if (!active || removed || state.status === 'idle') return null
  const left =
    running && state.endsAt !== null ? Math.max(0, state.endsAt - now) : (state.remainingMs ?? 0)
  const total = state.phaseMs
  const label = `${modeLabel(state.mode)} ${formatClock(left)}${running ? '' : ` · ${m.pomodoro_paused()}`}`
  return {
    icon: Timer,
    label,
    rank: 'timer',
    to: active.path,
    progress: total ? Math.round((1 - left / total) * 100) : undefined,
  }
}
