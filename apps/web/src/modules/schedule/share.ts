import { CalendarArrowDown, Image as ImageIcon, Link2, type LucideIcon } from 'lucide-react'
import { m } from '@/paraglide/messages'

/**
 * What leaves the calendar: a picture, a one-off .ics file, or a subscription link (where other
 * programs can reach Semestra: `reachable`, M19 §4).
 */
export type ShareKind = 'image' | 'ics' | 'feed'

export const SHARE_KINDS: readonly {
  kind: ShareKind
  icon: LucideIcon
  label: () => string
  description: () => string
}[] = [
  {
    kind: 'image',
    icon: ImageIcon,
    label: () => m.schedule_share_image(),
    description: () => m.schedule_share_image_description(),
  },
  {
    kind: 'ics',
    icon: CalendarArrowDown,
    label: () => m.schedule_share_ics(),
    description: () => m.schedule_share_ics_description(),
  },
  {
    kind: 'feed',
    icon: Link2,
    label: () => m.schedule_share_feed(),
    description: () => m.schedule_share_feed_description(),
  },
]
