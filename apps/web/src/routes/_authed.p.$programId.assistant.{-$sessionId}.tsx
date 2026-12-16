import { agentSessionListOptions } from '@semestra/api-client/react-query'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { AssistantPage } from '@/modules/assistant/components/AssistantPage'
import { prepareSession } from '@/modules/assistant/session'

/** The assistant as a full page (M12 §6.1): `/p/$programId/assistant/$sessionId?`. */
export const Route = createFileRoute('/_authed/p/$programId/assistant/{-$sessionId}')({
  // The conversation list (the sidebar's history) starts with the page, not once the sidebar
  // has rendered. An open conversation's messages come with the page's code: the page shows once
  // they are here (at once when cached, as for a conversation just created on it). The renderer
  // of its answers starts loading alongside, without holding the page: a new conversation gets
  // its address while its first answer is on the way.
  loader: ({ context, params }) => {
    void context.queryClient.prefetchQuery(agentSessionListOptions({ query: { limit: 100 } }))
    if (!params.sessionId) return
    // A conversation that cannot be read shows why on the page.
    return prepareSession(context.queryClient, params.sessionId).then(
      () => undefined,
      () => undefined,
    )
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
