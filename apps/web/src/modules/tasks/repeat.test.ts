import { expect, test } from 'vitest'
import cases from './repeat-wording.cases.json'
import { fullRepeat, repeatWording, type Repeat } from './repeat'

// The server words repeats for Sem's card and the MCP form from the same cases
// (`agent/tests/test_shown.py`).
test.each(cases)(
  'a repeat is worded by its preset, interval and weekdays',
  ({ repeat, wording }) => {
    expect(repeatWording(fullRepeat(repeat as Repeat))).toEqual(wording)
  },
)
