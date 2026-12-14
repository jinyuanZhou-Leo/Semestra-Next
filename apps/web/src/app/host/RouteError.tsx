import { useRouter, type ErrorComponentProps } from '@tanstack/react-router'
import { retryFailedLoads } from '@/app/extensions'
import { RetryAlert } from '@/components/RetryAlert'

/**
 * What a route shows when its loader or page throws (the router's `defaultErrorComponent`): the
 * error in place of that route only, so under the signed-in layout the sidebar stays and only the
 * page area has it. Retry loads the code that failed to download and the route again
 * (the router reads the route again and re-renders it, which replaces the error).
 */
export function RouteError({ error }: ErrorComponentProps) {
  const router = useRouter()
  return (
    <div className="flex min-h-0 flex-1 flex-col p-4">
      <RetryAlert
        error={error}
        className="mx-auto max-w-xl"
        onRetry={() => {
          retryFailedLoads()
          void router.invalidate()
        }}
      />
    </div>
  )
}
