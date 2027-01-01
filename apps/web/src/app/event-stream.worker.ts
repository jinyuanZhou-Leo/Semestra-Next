import { createHub } from './event-stream-hub'

const connect = createHub()
// `self` is a SharedWorkerGlobalScope, which TypeScript's DOM library does not have.
;(self as unknown as { onconnect: (event: MessageEvent) => void }).onconnect = (event) =>
  connect(event.ports[0]!)
