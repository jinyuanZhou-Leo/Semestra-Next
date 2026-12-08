import { formatTimeAgo } from '@/lib/format'

/**
 * "1 hour ago" for a status line, or with `label` a short sentence around it ("Checked 1 hour
 * ago"); the exact time stays in `dateTime` (owner: no tooltip).
 */
export function TimeAgo({
  value,
  label,
}: {
  value: string
  label?: (ago: { ago: string }) => string
}) {
  const ago = formatTimeAgo(value)
  return (
    <time dateTime={value} className="text-xs text-muted-foreground">
      {label ? label({ ago }) : ago}
    </time>
  )
}
