import { CloudDownload } from 'lucide-react'
import { useState } from 'react'
import type { FieldOriginProps, OriginValue } from '@/components/field-origins'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/tooltip'
import { formatValue } from './labels'
import { useProgramId, useSync } from './status'

/**
 * Beside a field of an imported item whose saved value differs from the LMS's (M09 §4.4): puts
 * the LMS's value into the form, its value in the tooltip. Gone once used.
 */
export default function FollowButton({ targetId, field, onApply, refuse }: FieldOriginProps) {
  const { status, provider } = useSync(useProgramId())
  const [used, setUsed] = useState(false)
  const differs = status?.different.find((d) => d.target_id === targetId && d.field === field)
  if (!differs || !provider || used) return null
  const refused = refuse?.(differs.platform as OriginValue) ?? null
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            size="icon"
            variant="outline"
            aria-label={m.lms_sync_follow({ provider })}
            // Focusable while disabled, so the reason stays reachable from the keyboard.
            disabled={refused !== null}
            focusableWhenDisabled
            // As tall as the field beside it, whatever that is: stretched across the row, and square.
            className="aspect-square h-auto min-h-9 w-auto self-stretch aria-disabled:opacity-50"
            onClick={() => {
              onApply(differs.platform as OriginValue)
              setUsed(true)
            }}
          />
        }
      >
        <CloudDownload aria-hidden />
      </TooltipTrigger>
      <TooltipContent>
        {m.lms_sync_follow_value({ provider, value: formatValue(field, differs.platform) })}
        {refused ? <p>{refused}</p> : null}
      </TooltipContent>
    </Tooltip>
  )
}
