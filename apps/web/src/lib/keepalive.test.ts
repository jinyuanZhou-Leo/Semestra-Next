import { expect, test } from 'vitest'
import { sendKeepalive } from './keepalive'

/** A request that settles when the test says. */
function held() {
  const sent: boolean[] = []
  let settle = () => {}
  const send = (keepalive: boolean) => {
    sent.push(keepalive)
    return new Promise<void>((resolve) => {
      settle = resolve
    })
  }
  return { sent, send, settle: () => settle() }
}

test('Chinese text is measured in bytes: 22,000 characters are over the 64 KiB budget', async () => {
  const request = held()
  const done = sendKeepalive({ text: '中'.repeat(22_000) }, request.send)
  expect(request.sent).toEqual([false])
  request.settle()
  await done
})

test('the budget is shared by the requests in flight, and freed when they settle', async () => {
  const first = held()
  const second = held()
  const third = held()
  const body = { text: 'x'.repeat(40_000) }

  const one = sendKeepalive(body, first.send)
  const two = sendKeepalive(body, second.send)
  // Together they would be over: the second goes as an ordinary request.
  expect(first.sent).toEqual([true])
  expect(second.sent).toEqual([false])

  first.settle()
  second.settle()
  await Promise.all([one, two])
  const three = sendKeepalive(body, third.send)
  expect(third.sent).toEqual([true])
  third.settle()
  await three
})
