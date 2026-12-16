import { agentSessionListOptions } from '@semestra/api-client/react-query'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { AssistantPage } from '@/modules/assistant/components/AssistantPage'
import { prepareSession } from '@/modules/assistant/session'

/** The assistant as a full page (M12 §6.1): `/p/$programId/assistant/$sessionId?`. */
export const Route = createFileRoute('/_authed/p/$programId/assistant/{-$sessionId}')({
  // The conversation list (the sidebar's history) starts with the page, not once the sidebar
  // has rendered. Coming to the page with a conversation, its messages come with the page's code:
  // the page shows once they are here. The renderer of its answers starts loading alongside,
  // without holding the page.
  //
  // Opening another conversation on the page (`stay`) does not wait: the router keeps the page
  // on screen until its loader resolves (a pending component does not show for the same route),
  // so the click would leave the last conversation there, longer the longer the next one is.
  // The page switches at once and the messages load in place; pointing at it in the history has
  // usually fetched them already (`prepareOnIntent`).
  loader: ({ context, params, cause }) => {
    void context.queryClient.prefetchQuery(agentSessionListOptions({ query: { limit: 100 } }))
    if (!params.sessionId) return
    // A conversation that cannot be read shows why on the page.
    const ready = prepareSession(context.queryClient, params.sessionId).then(
      () => undefined,
      () => undefined,
    )
    return cause === 'stay' ? undefined : ready
  },
  component: Assistant,
})

function Assistant() {
  const { programId, sessionId } = Route.useParams()
  const navigate = useNavigate({ from: Route.fullPath })
  return (
    <AssistantPage
      programId={programId}
      sessionId={sessionId ?? null}
      onNavigate={(id, options) =>
        void navigate({
          to: '/p/$programId/assistant/{-$sessionId}',
          params: { programId, sessionId: id ?? undefined },
          replace: options?.replace,
        })
      }
      onRoutines={() =>
        void navigate({ to: '/p/$programId/assistant/routines', params: { programId } })
      }
    />
  )
}
