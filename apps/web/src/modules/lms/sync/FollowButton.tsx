import { CloudDownload } from 'lucide-react'
import { useState } from 'react'
import type { FieldOriginProps, OriginValue } from '@/components/field-origins'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/tooltip'
import { formatValue } from './labels'
import { useProgramId, useSync } from './status'

/**
 * Beside a field of an imported item whose saved value differs from the LMS's (M09 §4.1): puts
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
            size="xs"
            variant="outline"
            // Focusable while disabled, so the reason stays reachable from the keyboard.
            disabled={refused !== null}
            focusableWhenDisabled
            // Its height kept within the label's line (or the field's), so it never moves the row.
            className="-my-1 text-primary aria-disabled:opacity-50"
            onClick={() => {
              onApply(differs.platform as OriginValue)
              setUsed(true)
            }}
          />
        }
      >
        <CloudDownload data-icon="inline-start" aria-hidden />
        {m.lms_sync_follow_short({ provider })}
      </TooltipTrigger>
      <TooltipContent>
        {m.lms_sync_follow_value({ provider, value: formatValue(field, differs.platform) })}
        {refused ? <p>{refused}</p> : null}
      </TooltipContent>
    </Tooltip>
  )
}
