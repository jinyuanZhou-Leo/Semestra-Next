import { Minus, Plus } from 'lucide-react'
import { useEffect } from 'react'
import { CARD_LABEL, CARD_RING, CARD_RING_STROKE, CARD_VALUE } from '@/app/board/card-ui'
import type { CardProps } from '@/app/extensions'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Ring } from '@/components/Ring'
import { useCardSettings } from '../plugin-kit/useCardSettings'
import { currentValue, ratio, stepped } from './counter'
import { registerReset } from './resetBus'
import type { CounterSettings } from './schema'

/** Counter card (M14 §1): a count between a minimum and a maximum, optionally as a ring. */
export default function CounterCard({ instanceId, size, settings }: CardProps<CounterSettings>) {
  const { value: current, update } = useCardSettings(instanceId, settings, 300)
  const initial = current.initial
  useEffect(
    () => registerReset(instanceId, () => update({ value: initial })),
    [instanceId, update, initial],
  )
  const count = currentValue(current)
  const label = current.label || m.counter_default_label()
  const showRing = current.show_ring && size !== 's'
  // From m up the card's title already says "Counter": only a name of the user's own adds to it.
  const showLabel = size === 's' || current.label !== ''

  const step = (direction: 1 | -1) => update({ value: stepped(current, direction) })

  const controls = (
    <div className="flex items-center gap-2">
      <Button
        variant="outline"
        size="icon"
        aria-label={m.counter_decrease({ label })}
        disabled={count <= current.min}
        onClick={() => step(-1)}
      >
        <Minus aria-hidden />
      </Button>
      <Button
        size="icon"
        aria-label={m.counter_increase({ label })}
        disabled={count >= current.max}
        onClick={() => step(1)}
      >
        <Plus aria-hidden />
      </Button>
    </div>
  )

  const number = (
    <output
      aria-live="polite"
      aria-label={m.counter_value({ label, value: count })}
      className={showRing ? 'font-heading text-2xl font-semibold tabular-nums' : CARD_VALUE}
    >
      {count}
    </output>
  )

  if (showRing) {
    // m: the ring, the user's own name for the count if any, the buttons; the card's title row
    // already says "Counter".
    return (
      <div className="flex h-full items-center gap-4">
        <Ring ratio={ratio(current)} className={CARD_RING[size]} strokeWidth={CARD_RING_STROKE}>
          {number}
        </Ring>
        <p className="min-w-0 flex-1 truncate text-sm font-medium" title={label}>
          {current.label}
        </p>
        {controls}
      </div>
    )
  }
  return (
    <div className="flex h-full flex-col justify-between gap-1">
      <div className="flex min-w-0 flex-col gap-1">
        {showLabel ? (
          <p className={CARD_LABEL} title={label}>
            {label}
          </p>
        ) : null}
        {number}
      </div>
      {controls}
    </div>
  )
}
