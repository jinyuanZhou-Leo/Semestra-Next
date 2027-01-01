/** jsdom has no EventSource. Tests drive this one: `FakeEventSource.last().emit({type, data})`. */
export class FakeEventSource {
  static readonly CLOSED = 2
  static instances: FakeEventSource[] = []
  static last(): FakeEventSource {
    const source = FakeEventSource.instances.at(-1)
    if (!source) throw new Error('no EventSource was opened')
    return source
  }

  onopen: ((event: Event) => void) | null = null
  onmessage: ((event: MessageEvent<string>) => void) | null = null
  onerror: ((event: Event) => void) | null = null
  closed = false
  /** 0 connecting, 1 open, 2 closed: what the browser sets when the server refuses the stream. */
  readyState = 1

  constructor(
    readonly url: string,
    readonly init?: EventSourceInit,
  ) {
    FakeEventSource.instances.push(this)
  }

  open() {
    this.onopen?.(new Event('open'))
  }

  emit(message: unknown) {
    this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(message) }))
  }

  /** The server answers with an error: the browser gives up on the stream. */
  refuse() {
    this.close()
    this.onerror?.(new Event('error'))
  }

  close() {
    this.closed = true
    this.readyState = 2
  }
}
