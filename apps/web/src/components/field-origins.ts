import type { ComponentType } from 'react'

/** The fields another source (the LMS) keeps a value of, in the forms the API gives them. */
type OriginField = 'title' | 'due_at' | 'weight' | 'score'

/**
 * `title` a string, `due_at` `{ date, time }` (time `HH:MM:SS` or null), `weight` a number,
 * `score` `{ points_earned, points_possible }` or `{ score_percentage }`.
 */
export type OriginValue =
  | string
  | number
  | { date: string; time: string | null }
  | { points_earned?: number; points_possible?: number; score_percentage?: number }

export type FieldOriginProps = {
  /** The assessment or task being edited. */
  targetId: string
  field: OriginField
  /** Puts the source's value into the form; saving it is the user's confirmation. */
  onApply: (value: OriginValue) => void
  /**
   * Why the form can't take this value as it stands (a due date past the repeat's end), or null.
   * The button then stays, disabled, with the reason in its tooltip.
   */
  refuse?: (value: OriginValue) => string | null
  /** The height of the field beside it, which the button matches: `default` h-9, `lg` h-10. */
  size?: 'default' | 'lg'
}

/**
 * Extension point `fieldOrigins`: a module that keeps its own value of an assessment's or a
 * task's field (M09's sync) contributes a button the edit forms show beside the field while the
 * saved value differs from the module's.
 */
export const FIELD_ORIGINS = 'fieldOrigins'

export type FieldOrigin = { id: string; Button: ComponentType<FieldOriginProps> }
