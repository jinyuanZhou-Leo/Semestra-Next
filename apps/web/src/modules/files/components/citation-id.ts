/** `"<item_id>:p3-4"` → the file and its page range; null for anything else. */
export function parseCitation(id: string): { itemId: string; from: number; to: number } | null {
  const match = /^(.+):p(\d+)-(\d+)$/.exec(id)
  if (!match?.[1]) return null
  return { itemId: match[1], from: Number(match[2]), to: Number(match[3]) }
}
