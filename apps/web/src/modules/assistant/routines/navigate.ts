import { useNavigate } from '@tanstack/react-router'

/** Where the routines pages go: a conversation (or a new one), a routine (or the list). */
export function useRoutinesNavigate(programId: string) {
  const navigate = useNavigate()
  return {
    session: (id: string | null) =>
      void navigate({
        to: '/p/$programId/assistant/{-$sessionId}',
        params: { programId, sessionId: id ?? undefined },
      }),
    routine: (id: string | null) =>
      void (id
        ? navigate({
            to: '/p/$programId/assistant/routines/$routineId',
            params: { programId, routineId: id },
          })
        : navigate({ to: '/p/$programId/assistant/routines', params: { programId } })),
  }
}
