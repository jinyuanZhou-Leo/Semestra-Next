/** Natural order: numbers by size, text with its numbers by value ("A2" before "A10"), case ignored. */
export function compareNatural(a: string | number, b: string | number): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' })
}
