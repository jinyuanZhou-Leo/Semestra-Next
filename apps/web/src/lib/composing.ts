/**
 * Whether this key press belongs to an input method's composition: the Enter or Escape that picks
 * or drops a candidate is not meant for the field. Safari fires `compositionend` before that
 * keydown, so there `isComposing` is already false and only `keyCode` 229 tells.
 */
export function isComposing(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229
}
