import type { AgentProposalOut, MemoryOut } from '@semestra/api-client'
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

/** How an unfinished answer ended (its `interrupted` block). */
export type Interrupted =
  | { by: 'stop' }
  | { by: 'error'; code: string; params: Record<string, unknown> }

/** Why a turn paused: the same call over and over. */
export type PauseReason = 'loop'

/** The server-sent events of a turn (M12 §4). */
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

export type AgentEvent =
  /** First of every turn: the last row stored before it (what following from the start rebuilds). */
  | { event: 'start'; data: { after: string | null } }
  | { event: 'message_start'; data: { message_id: string } }
  | { event: 'text_delta'; data: { message_id: string; text: string } }
  | { event: 'reasoning_delta'; data: { message_id: string; text: string } }
  | {
      event: 'message_end'
      data: { message_id: string; stopped?: boolean; input_tokens?: number; output_tokens?: number }
    }
  | {
      event: 'tool_call'
      data: { message_id: string; call_id: string; name: string; args: Record<string, unknown> }
    }
  | {
      event: 'tool_result'
      data: {
        message_id: string
        call_id: string
        name: string
        ok: boolean
        error_code: string | null
        changed?: boolean
        /** A change to the user's data, whether or not it went through. */
        write?: boolean
        /** What a memory call saved, updated or forgot: the chat offers to undo it. */
        memory?: RememberedMemory
        /** Names and counts for the step's line (`agent/display.py`). */
        display?: StepDisplay
      }
    }
  | { event: 'citation'; data: Citation }
  | { event: 'proposal'; data: AgentProposalOut }
  | { event: 'title'; data: { title: string } }
  /** Older turns being made smaller (M12 §3.4); `done` up to that row, `skipped` when not. */
  | {
      event: 'compaction'
      data: { status: 'running' | 'done' | 'skipped'; until?: string }
    }
  /** The turn stopped at a limit (M12 §3.2); `continue` picks it up again. */
  | { event: 'paused'; data: { message_id: string; reason: PauseReason } }
  /** The answer was cut short: stopped by the user, or ended by an error (stored on it). */
  | { event: 'interrupted'; data: { message_id: string } & Interrupted }
  | { event: 'error'; data: { code: string; params: Record<string, unknown> } }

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
