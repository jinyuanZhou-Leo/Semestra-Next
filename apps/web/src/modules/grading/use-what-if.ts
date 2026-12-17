import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { updateUiPref, useUiPref } from '@/app/ui-pref'
import { omitKey } from '@/lib/omit'
import { m } from '@/paraglide/messages'

/** What plan mode keeps of a course or a term: whether it is on, and assumed percentages by id. */
type PlanState = { plan: boolean; scores: Record<string, number> }

/**
 * Plan mode on a grades page (M03 §5.1 a course, §5.2 a term), kept in UI state `key` per course
 * or term: turning it on or off, assuming a percentage for an assessment or course (null clears
 * it), and clearing every assumption with an undo in the toast. A value saved before one of its
 * fields existed reads that field's default.
 */
export function useWhatIf<T extends PlanState>(key: string, scopeId: string, defaults: T) {
  const queryClient = useQueryClient()
  const [stored, setWhatIf] = useUiPref<T>(key, defaults, { scope: scopeId })
  const whatIf: T = { ...defaults, ...stored }
  return {
    whatIf,
    setWhatIf,
    setPlan: (plan: boolean) => setWhatIf({ ...whatIf, plan }),
    assume: (id: string, percent: number | null) => {
      const rest = omitKey(whatIf.scores, id)
      setWhatIf({ ...whatIf, scores: percent === null ? rest : { ...rest, [id]: percent } })
    },
    clearAssumptions: () => {
      const before = whatIf.scores
      setWhatIf({ ...whatIf, scores: {} })
      // Undo brings back only the scores, on top of whatever changed since (the target, plan mode,
      // assumptions typed after clearing). The key is the one `useUiPref` keeps it under.
      const undo = () =>
        void updateUiPref<T>(queryClient, `${key}.${scopeId}`, (current) => ({
          ...defaults,
          ...current,
          scores: { ...before, ...current?.scores },
        }))
      toast(m.grading_plan_cleared(), { action: { label: m.common_undo(), onClick: undo } })
    },
  }
}
