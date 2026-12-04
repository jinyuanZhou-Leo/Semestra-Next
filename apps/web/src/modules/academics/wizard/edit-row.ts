import { isYearLongCode } from '../year-long'
import type { DraftRow } from './draft'

/** A row after an edit: until year-long is chosen, a full-year code (MAT137Y1) turns it on. */
export function editRow(row: DraftRow, change: Partial<DraftRow>): DraftRow {
  const next = { ...row, ...change }
  if ('yearLong' in change) return { ...next, yearLongChosen: true }
  if ('code' in change && !row.yearLongChosen)
    return { ...next, yearLong: isYearLongCode(next.code) }
  return next
}
