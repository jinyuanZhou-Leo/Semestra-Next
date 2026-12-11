import { Flame } from 'lucide-react'
import { defineModule, preloadable } from '@/app/extensions'
import { MOBILE_TODAY_SECTIONS, type MobileTodaySection } from '@/modules/schedule/types'
import { m } from '@/paraglide/messages'

/**
 * M14 §2 习惯打卡: one card per habit. The ring checks in today; at m and l the card also shows the
 * past weeks. The old calendar card `habit.board` was folded into it (migration 0028).
 */
export default defineModule({
  id: 'habit-streak',
  kind: 'plugin',
  name: m.habit_name,
  description: m.habit_description,
  icon: Flame,
  cards: [
    {
      id: 'habit.ring',
      scopes: ['program', 'term', 'course', 'today'],
      title: m.habit_ring_title,
      description: m.habit_ring_description,
      icon: Flame,
      sizes: ['s', 'm', 'l'],
      defaultSize: 's',
      component: preloadable(() => import('./HabitRingCard')),
      settings: () => import('./schema'),
      prefetch: null,
      multiple: true,
    },
  ],
  realtimeInvalidations: {
    // A day was checked or unchecked: on this card (which refetched already) or by Sem.
    'habit.checkin.updated': [
      (data) => [
        { _id: 'habitStreakGet', path: { instance_id: data.instance_id } },
        { _id: 'habitCheckinList', path: { instance_id: data.instance_id } },
        'habitHabitList',
      ],
    ],
  },
  extensions: {
    [MOBILE_TODAY_SECTIONS]: [
      {
        id: 'habit.today',
        order: 10,
        component: preloadable(() => import('./mobile/TodayHabits')),
      },
    ] satisfies MobileTodaySection[],
  },
})
