import { expect, test } from 'vitest'
import { escapeCurrency } from './math-dollars'

test('formulas keep their dollar signs and amounts lose theirs', () => {
  expect(escapeCurrency('Use $x^2$ here.')).toBe('Use $x^2$ here.')
  expect(escapeCurrency('It costs $5 and $10.')).toBe('It costs \\$5 and \\$10.')
  expect(escapeCurrency('$3 \\times 4$ is 12, not $3.')).toBe('$3 \\times 4$ is 12, not \\$3.')
})

test('code and display formulas are left as written', () => {
  const text = ['`$5 and $10`', '```', 'echo $HOME', '```', '$$', 'a = $5', '$$'].join('\n')
  expect(escapeCurrency(text)).toBe(text)
})
