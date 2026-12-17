/**
 * What an `*.updated` event changed (M00 §4.7): `changedFields(data)('name', 'code')` is true
 * when the event's `fields` lists one of them. An event without `fields` may have changed
 * anything (a restore, an import, a write that does not track its fields), so every field counts
 * as changed: a handler narrows what it refetches only by what the event says did not change.
 *
 * In its own file so module manifests can use it without loading the realtime client.
 */
export function changedFields(data: Readonly<Record<string, unknown>>) {
  const listed = data.fields
  if (!Array.isArray(listed)) return (..._fields: string[]) => true
  return (...fields: string[]) => fields.some((field) => listed.includes(field))
}
