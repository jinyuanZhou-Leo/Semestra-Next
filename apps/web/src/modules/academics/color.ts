import type { Course, HexColor, PaletteColor } from '@semestra/api-client'
import { subjectColor } from '@/lib/subject-color'

/**
 * Display color of a course (M02 §2): its own color, else its subject's, else a palette slot.
 * The backend resolves the priority into `resolved_color`; this maps it to a CSS color.
 */
export function courseColor(course: Pick<Course, 'resolved_color'>): string {
  return subjectColor(course.resolved_color)
}

/** How academics stores a color (`{palette: n}` or `{hex}`); null follows the subject. */
export type ColorRef = PaletteColor | HexColor

/** A stored color as the picker's value (`subject-n` or `#rrggbb`). */
export function fromColorRef(ref: ColorRef | null): string | null {
  if (!ref) return null
  return 'palette' in ref ? `subject-${ref.palette}` : ref.hex
}

/** The picker's value as academics stores it. */
export function toColorRef(value: string | null): ColorRef | null {
  if (!value) return null
  const slot = /^subject-(\d+)$/.exec(value)
  return slot ? { palette: Number(slot[1]) } : { hex: value }
}

/** Navigation label: the alias, else the code, else the title. */
export function courseLabel(course: Pick<Course, 'alias' | 'code' | 'title'>): string {
  return course.alias || course.code || course.title
}
