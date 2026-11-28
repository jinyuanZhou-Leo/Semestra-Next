import type { HabitSummary } from '@semestra/api-client'
import {
  habitCheckinToggleMutation,
  habitHabitListOptions,
  habitHabitListQueryKey,
} from '@semestra/api-client/react-query'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check } from 'lucide-react'
import { MobileList, MobileSection } from '@/app/mobile/MobilePage'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { useDialogTarget } from '@/lib/dialog-target'
import { toastError } from '@/lib/errors'
import { formatDate } from '@/lib/format'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import { colorTint, colorVar } from '../../plugin-kit/colors'
import { HabitIcon } from '../icons'

/**
 * The habits on the phone's Today (M17 §4.3): every habit card of the Program, checked in for
 * today with one tap; taking a check-in back asks first, as on the card. The cards themselves
 * (and adding or changing habits) stay on the desktop board.
 */
export default function TodayHabits({ programId }: { programId: string }) {
  const queryClient = useQueryClient()
  // No event tells of check-ins made elsewhere: read again on coming back.
  const habits = useQuery({
    ...habitHabitListOptions({ path: { program_id: programId } }),
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
  }).data?.items
  const unchecking = useDialogTarget<HabitSummary>()
  const toggle = useMutation({
    ...habitCheckinToggleMutation(),
    onError: toastError,
    onSettled: (_data, _error, variables) => {
      void queryClient.invalidateQueries({
        queryKey: habitHabitListQueryKey({ path: { program_id: programId } }),
      })
      for (const id of ['habitStreakGet', 'habitCheckinList']) {
        void queryClient.invalidateQueries({
          queryKey: [{ _id: id, path: { instance_id: variables.path.instance_id } }],
        })
      }
    },
  })
  if (!habits || habits.length === 0) return null
  const send = (habit: HabitSummary) =>
    toggle.mutate({
      path: { instance_id: habit.instance_id },
      body: { date: habit.stats.today },
    })
  return (
    <MobileSection title={m.mobile_habits()}>
      <MobileList label={m.mobile_habits()}>
        {habits.map((habit) => {
          const { stats } = habit
          const done = stats.checked_today
          const pending =
            toggle.isPending && toggle.variables?.path.instance_id === habit.instance_id
          const shown = pending ? !done : done
          return (
            <li key={habit.instance_id} className="flex items-center gap-3 px-4 py-2.5">
              <span
                aria-hidden
                className="flex size-9 shrink-0 items-center justify-center rounded-full"
                style={{ backgroundColor: colorTint(habit.color), color: colorVar(habit.color) }}
              >
                <HabitIcon name={habit.icon} className="size-4.5" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{habit.name || m.habit_default_name()}</div>
                <div className="truncate text-xs text-muted-foreground tabular-nums">
                  {stats.goal === 'weekly'
                    ? m.habit_week_progress({
                        done: stats.period_done,
                        target: stats.period_target,
                      })
                    : m.habit_streak_days({ count: stats.current_streak })}
                </div>
              </div>
              <button
                type="button"
                aria-pressed={shown}
                aria-label={`${m.habit_check_in()}: ${habit.name || m.habit_default_name()}`}
                className={cn(
                  'flex size-9 shrink-0 items-center justify-center rounded-full border-2 transition-colors',
                  shown ? 'border-transparent text-white' : 'border-border text-transparent',
                )}
                style={shown ? { backgroundColor: colorVar(habit.color) } : undefined}
                disabled={pending}
                onClick={() => (done ? unchecking.show(habit) : send(habit))}
              >
                <Check aria-hidden className="size-5" strokeWidth={2.75} />
              </button>
            </li>
          )
        })}
      </MobileList>
      <ConfirmDialog
        {...unchecking.props}
        title={m.habit_uncheck_title()}
        description={m.habit_uncheck_description({
          date: unchecking.target ? formatDate(unchecking.target.stats.today) : '',
        })}
        confirmLabel={m.habit_uncheck_confirm()}
        onConfirm={() => {
          if (unchecking.target) send(unchecking.target)
          unchecking.close()
        }}
      />
    </MobileSection>
  )
}
