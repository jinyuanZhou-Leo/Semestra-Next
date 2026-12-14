import { CircleAlert } from 'lucide-react'
import { errorMessage } from '@/lib/errors'
import { m } from '@/paraglide/messages'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/ui/alert'
import { Button } from '@/ui/button'

/** A read that failed: the reason in one line (under an optional title) and a retry button. */
export function RetryAlert({
  error,
  title,
  onRetry,
  className,
}: {
  error: unknown
  title?: string
  onRetry: () => void
  className?: string
}) {
  return (
    <Alert variant="destructive" className={className}>
      <CircleAlert aria-hidden />
      {title ? <AlertTitle>{title}</AlertTitle> : null}
      <AlertDescription>{errorMessage(error)}</AlertDescription>
      <AlertAction>
        <Button variant="outline" size="sm" onClick={onRetry}>
          {m.common_retry()}
        </Button>
      </AlertAction>
    </Alert>
  )
}
