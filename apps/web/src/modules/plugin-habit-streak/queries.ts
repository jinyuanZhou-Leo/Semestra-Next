import type { HabitList, HabitStreakGet } from '@semestra/api-client'
import {
  habitCheckinToggleMutation,
  habitCheckinListOptions,
  habitHabitListOptions,
  habitStreakGetOptions,
} from '@semestra/api-client/react-query'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { markUpToDate, requestIdOf, withRequestId } from '@/app/own-requests'
import { toastError } from '@/lib/errors'
import type { HabitSettings } from './schema'

/** Stats follow the goal in the card's settings, which the backend reads: refetch when it changes. */
export function useHabitStats(instanceId: string, settings: HabitSettings, enabled = true) {
  const options = habitStreakGetOptions({ path: { instance_id: instanceId } })
  return useQuery({
    ...options,
    enabled,
    // `tags` is part of the key, so a new goal means a new query.
    queryKey: [{ ...options.queryKey[0], tags: [settings.goal, String(settings.weekly_target)] }],
    // The backend says what "today" is in the Program's zone: ask again now and then, so a card
    // left open overnight does not check in yesterday.
    refetchInterval: 5 * 60_000,
  })
}

/** The Program's day and week start (from its habit list), for a habit not added yet. */
export function useProgramHabitDay(programId: string, enabled: boolean) {
  return useQuery({
    ...habitHabitListOptions({ path: { program_id: programId } }),
    enabled,
    select: (list) => ({ today: list.today, week_start: list.week_start }),
  })
}

export function useHabitCheckins(instanceId: string, range: { from: string; to: string } | null) {
  return useQuery({
    ...habitCheckinListOptions({
      path: { instance_id: instanceId },
      query: { from_date: range?.from ?? '', to_date: range?.to ?? '' },
    }),
    enabled: range !== null,
  })
}

/**
 * Toggles a day. The response carries the new stats: the Program's habit list (the phone's Today)
 * takes them at once, so its button does not go back before a refetch; the cards refetch theirs.
 */
export function useToggleCheckin(
  instanceId: string,
  onToggled?: (stats: HabitStreakGet, checked: boolean) => void,
) {
  const queryClient = useQueryClient()
  return useMutation({
    ...withRequestId(habitCheckinToggleMutation()),
    onError: toastError,
    onSuccess: (result, variables) => {
      // Query keys are `[{ _id, path, ... }]` and match by subset, so these hit every range/goal.
      for (const id of ['habitStreakGet', 'habitCheckinList']) {
        void queryClient.invalidateQueries({
          queryKey: [{ _id: id, path: { instance_id: instanceId } }],
        })
      }
      queryClient.setQueriesData<HabitList>({ queryKey: [{ _id: 'habitHabitList' }] }, (list) =>
        list
          ? {
              ...list,
              items: list.items.map((habit) =>
                habit.instance_id === instanceId ? { ...habit, stats: result.stats } : habit,
              ),
            }
          : list,
      )
      // That list already shows this check-in, so the change's own event does not refetch it.
      markUpToDate(queryClient, requestIdOf(variables), { queryKey: [{ _id: 'habitHabitList' }] })
      onToggled?.(result.stats, result.checked)
    },
  })
}
