import { useRouter, type ErrorComponentProps } from '@tanstack/react-router'
import { CircleAlert } from 'lucide-react'
import { errorMessage } from '@/lib/errors'
import { m } from '@/paraglide/messages'
import { Alert, AlertAction, AlertDescription } from '@/ui/alert'
import { Button } from '@/ui/button'

/**
 * What a route shows when its loader or page throws (the router's `defaultErrorComponent`): the
 * error in place of that route only, so under the signed-in layout the sidebar stays and only the
 * page area has it. Retry loads the route again.
 */
export function RouteError({ error, reset }: ErrorComponentProps) {
  const router = useRouter()
  return (
    <div className="flex min-h-0 flex-1 flex-col p-4">
      <Alert variant="destructive" className="mx-auto max-w-xl">
        <CircleAlert aria-hidden />
        <AlertDescription>{errorMessage(error)}</AlertDescription>
        <AlertAction className="top-1/2 -translate-y-1/2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              reset()
              void router.invalidate()
            }}
          >
            {m.common_retry()}
          </Button>
        </AlertAction>
      </Alert>
    </div>
  )
}
