import type { HabitSummary } from '@semestra/api-client'
import { habitHabitListOptions } from '@semestra/api-client/react-query'
import { useQuery } from '@tanstack/react-query'
import { Check } from 'lucide-react'
import { MobileList, MobileSection } from '@/app/mobile/MobilePage'
import { Ring } from '@/components/Ring'
import { m } from '@/paraglide/messages'
import { Toggle } from '@/ui/toggle'
import { colorTint, colorVar } from '../../plugin-kit/colors'
import { HabitIcon } from '../icons'
import { useCheckinFlow } from '../useCheckinFlow'

/**
 * The habits on the phone's Today (M17 §4.3): every habit card of the Program, checked in for
 * today with one tap through the cards' own flow (`useCheckinFlow`: taking a check-in back asks
 * first, a milestone is announced when the card says so). The cards themselves (and adding or
 * changing habits) stay on the desktop board.
 */
export default function TodayHabits({ programId }: { programId: string }) {
  // No event tells of check-ins made elsewhere: read again on coming back.
  const habits = useQuery({
    ...habitHabitListOptions({ path: { program_id: programId } }),
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
  }).data?.items
  if (!habits || habits.length === 0) return null
  return (
    <MobileSection title={m.mobile_habits()}>
      <MobileList label={m.mobile_habits()}>
        {habits.map((habit) => (
          <HabitRow key={habit.instance_id} habit={habit} />
        ))}
      </MobileList>
    </MobileSection>
  )
}

function HabitRow({ habit }: { habit: HabitSummary }) {
  const { stats } = habit
  const name = habit.name || m.habit_default_name()
  const color = colorVar(habit.color)
  const { press, dialog, pending } = useCheckinFlow(
    habit.instance_id,
    { show_toast: habit.show_toast, goal: stats.goal },
    { toast: true, currentStreak: stats.current_streak },
  )
  // While the answer is on its way the button shows where it is going; the answer's stats then
  // land in the list before it is done (`useToggleCheckin`), so it does not go back first.
  const checked = pending ? !stats.checked_today : stats.checked_today
  return (
    <li className="flex items-center gap-3 px-4 py-2.5">
      <span
        aria-hidden
        className="flex size-9 shrink-0 items-center justify-center rounded-full"
        style={{ backgroundColor: colorTint(habit.color), color }}
      >
        <HabitIcon name={habit.icon} className="size-4.5" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium">{name}</div>
        <div className="truncate text-xs text-muted-foreground tabular-nums">
          {stats.goal === 'weekly'
            ? m.habit_week_progress({ done: stats.period_done, target: stats.period_target })
            : m.habit_streak_days({ count: stats.current_streak })}
        </div>
      </div>
      {/* The card's ring, small: the day's or week's progress, a check once today is in. */}
      <Toggle
        pressed={checked}
        disabled={pending}
        aria-label={`${name}: ${checked ? m.habit_checked_today() : m.habit_check_in()}`}
        onPressedChange={() => press(stats.today, stats.checked_today)}
        className="size-10 shrink-0 rounded-full bg-transparent p-0 hover:bg-transparent aria-pressed:bg-transparent"
      >
        <Ring ratio={stats.period_done / stats.period_target} color={color} className="size-10">
          {checked ? <Check aria-hidden className="size-5" style={{ color }} /> : null}
        </Ring>
      </Toggle>
      {dialog}
    </li>
  )
}
