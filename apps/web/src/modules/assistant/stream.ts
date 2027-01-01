import type {
  AgentStreamEvent,
  MemoryOut,
  TurnFailedData,
  TurnPausedData,
  TurnStoppedData,
} from '@semestra/api-client'
import { EventSourceParserStream } from 'eventsource-parser/stream'
import { fetchWithReauth, toApiError } from '@/app/api'
import { apiUrl } from '@/lib/api-extras'
import type { Shown } from './labels'

/** One value a write changes (M12 §3.5); `count`: how many there are in all when `after` (or
 * `before`) lists only the first ones. */
/** One row of a write's before → after. `label` names a row by its data (a folder's name),
 * shown as is; otherwise `field` names it. */
export type Change = {
  field: string
  label?: string
  before?: unknown
  after?: unknown
  count?: number
  /** `before` and `after` as the server words them (`agent/shown.py`); the card words them. */
  shown?: { before?: Shown; after?: Shown }
}

/** What the server tells the chat about one tool call: names behind its ids, and counts. */
export type StepDisplay = {
  /** The values of a failed call's error, for its wording. */
  error_params?: Record<string, unknown>
  /** What it was about, by name (a term, a course code, a file). */
  target?: string[]
  /** How many items it read. */
  count?: number
  changed?: number
  created?: number
  updated?: number
  failed?: number
  /** An import's accepted items per type, and its open issues. */
  accepted?: Record<string, number>
  issues?: number
  /** What a write that ran without asking changed, as its card would have shown it. */
  changes?: Change[]
  /** Where that write can be seen. */
  link?: { to: string }
}

/** A file (M07), web page or earlier conversation quoted by a tool result; `[[cite:<id>]]` in the answer points at it. */
export type Citation = {
  id: string
  title?: string
  name?: string
  snippet?: string
  text?: string
  url?: string
  [key: string]: unknown
}

/** How an unfinished answer ended (its `interrupted` block): the `interrupted` event without
 * the answer's id. */
export type Interrupted = Omit<TurnStoppedData, 'message_id'> | Omit<TurnFailedData, 'message_id'>

/** Why a turn paused. */
export type PauseReason = TurnPausedData['reason']

/** A memory a call remembered, updated or forgot, as its result tells. */
export type RememberedMemory = {
  id: string
  name?: string
  /** The memory's line as the call left it. */
  description?: string
  /** The same, on results saved before memories had names. */
  content?: string
  /** Missing on results saved before forgetting was shown. */
  action?: 'remembered' | 'updated' | 'forgot'
  /** For `updated`: what the call replaced, which its undo puts back. */
  previous?: { name: string; type: MemoryOut['type']; description: string; body: string }
}

/** The server-sent events of a turn (M12 §4), as the server defines them (`stream_events.py`). */
export type AgentEvent = AgentStreamEvent

/** Reads an SSE response until it ends, calling `onEvent` for each event; returns the id of the
 * last one, for picking the turn up again (`followAgent`). */
async function readEvents(
  response: Response,
  onEvent: (event: AgentEvent) => void,
  onId: (id: string) => void,
): Promise<void> {
  if (!response.body) return
  // A reader rather than `for await`, which Safari's streams lacked until recently.
  const reader = response.body
    .pipeThrough(new TextDecoderStream())
    .pipeThrough(new EventSourceParserStream())
    .getReader()
  for (;;) {
    const { value: message, done } = await reader.read()
    if (done) return
    if (message.id) onId(message.id)
    if (!message.event) continue
    let data: unknown
    try {
      data = JSON.parse(message.data)
    } catch {
      continue // A malformed event is skipped; the transcript is re-read when the turn ends.
    }
    onEvent({ event: message.event, data } as AgentEvent)
  }
}

async function failed(response: Response): Promise<never> {
  const json: unknown = await response.json().catch(() => undefined)
  throw toApiError(json, response.status)
}

/**
 * POSTs to one of the streaming endpoints (send, decide, regenerate) and calls `onEvent` for
 * every event until the turn ends. Errors before the stream starts are thrown as `ApiError`; a
 * lost connection throws as `fetch` does, and `onId` has the last event seen.
 */
export async function streamAgent(
  path: string,
  body: unknown,
  onEvent: (event: AgentEvent) => void,
  onId: (id: string) => void,
  signal?: AbortSignal,
): Promise<void> {
  const response = await fetchWithReauth(apiUrl(path), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify(body),
    signal,
  })
  if (!response.ok) await failed(response)
  await readEvents(response, onEvent, onId)
}

/**
 * Follows the conversation's running turn: after `lastEventId`, or from its start (whose `start`
 * event says which rows the events rebuild). False when no turn is running.
 */
export async function followAgent(
  sessionId: string,
  lastEventId: string | null,
  onEvent: (event: AgentEvent) => void,
  onId: (id: string) => void,
  signal?: AbortSignal,
): Promise<boolean> {
  const response = await fetchWithReauth(apiUrl(`/agent/sessions/${sessionId}/events`), {
    headers: {
      Accept: 'text/event-stream',
      ...(lastEventId ? { 'Last-Event-ID': lastEventId } : {}),
    },
    signal,
  })
  if (response.status === 204) return false
  if (!response.ok) await failed(response)
  await readEvents(response, onEvent, onId)
  return true
}
