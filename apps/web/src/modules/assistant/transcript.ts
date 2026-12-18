import type {
  AgentCallOut,
  AgentMessageOut,
  AgentSessionDetail,
  TriggerItem,
} from '@semestra/api-client'
import type { MessageReference } from './prompt'
import type {
  AgentEvent,
  Citation,
  Interrupted,
  PauseReason,
  RememberedMemory,
  StepDisplay,
} from './stream'

type Block = Record<string, unknown>

/** Tool names travel as `module__thing__verb`; the UI shows capability names. */
export function capabilityName(tool: string): string {
  return tool.replaceAll('__', '.')
}

/** The tool Sem asks the user a question with; its card is answered, not approved. */
export const ASK_USER = 'ask_user'

export type StepStatus = 'running' | 'done' | 'error' | 'waiting' | 'rejected' | 'expired'

/** One tool call of an answer, shown as a collapsible "step" line (M12 §6.1). */
export type Step = {
  callId: string
  name: string
  args: Record<string, unknown>
  status: StepStatus
  errorCode: string | null
  /** The call as the server records it, when it is a confirmation card. */
  proposal: AgentCallOut | null
  /** What a memory call saved. */
  memory: RememberedMemory | null
  /** Names and counts for its line, once it has run. */
  display: StepDisplay | null
  /** It changed the user's data. */
  changed: boolean
  /** It is a change to the user's data (asked on a card or not), whether or not it went
   * through; memory calls are not. */
  write: boolean
}

export type AttachmentRef = { id: string; name: string; kind: 'image' | 'file' }

/** What the model did before it answered, in order: shown folded in the thinking block. */
export type ProcessEntry = {
  /** The model message it came from: one step of the model. */ message: string
} & (
  | { kind: 'reasoning'; key: string; text: string }
  | { kind: 'text'; key: string; text: string }
  | { kind: 'step'; key: string; step: Step }
)

/** What Sem said before asking, and its questions: shown outside the folded steps. */
export type Asked = { key: string; text: string; questions: Step[] }

export type ViewItem =
  | {
      kind: 'user'
      id: string
      text: string
      /** Skills, courses, terms and files picked with `/` and `@`, written in the text. */
      references: MessageReference[]
      attachments: AttachmentRef[]
      /** The routine that sent it (M12 自动任务), and the previous run's answer it carried. */
      routine: { id: string; title: string; scheduledFor: string } | null
      /** What a run on events ran on: the announcements, assignments, files or to-dos. */
      trigger: TriggerItem[] | null
      previous: { sessionId: string; scheduledFor: string } | null
    }
  | {
      /** One answer: every assistant message between two user messages. */
      kind: 'assistant'
      /** The first message of the answer (a stable key while more messages stream in). */
      id: string
      /** The last message; regenerating any message of the last answer replaces all of it. */
      lastId: string
      process: ProcessEntry[]
      /** The reply itself: the text of the last message once it no longer calls tools. */
      answer: string
      steps: Step[]
      asked: Asked[]
      /** The confirmation cards of the answer's calls. */
      proposals: AgentCallOut[]
      /** How long the model worked before answering; null for answers stored without it. */
      thinkingMs: number | null
      /** Cut short and not picked up again since: stopped, or ended by an error. */
      interrupted: Interrupted | null
    }
  | {
      /** Where the turns above were compacted: what the model sees of them is the summary. */
      kind: 'compacted'
      id: string
      summary: string
    }

type AssistantItem = Extract<ViewItem, { kind: 'assistant' }>

const str = (value: unknown): string => (typeof value === 'string' ? value : '')

function textOf(message: AgentMessageOut): string {
  return message.content
    .filter((b) => b.type === 'text')
    .map((b) => str(b.text))
    .join('')
}

function timingOf(message: AgentMessageOut): number | null {
  const ms = message.content.find((b) => b.type === 'timing')?.thinking_ms
  return typeof ms === 'number' ? ms : null
}

/**
 * Items already built, by their first message. The query cache shares unchanged objects between
 * updates, so an item whose messages, results and cards are the same objects is reused as is:
 * while an answer streams, only the last item is new and the earlier ones skip rendering.
 */
const built = new WeakMap<AgentMessageOut, { deps: unknown[]; item: ViewItem }>()

function reuse(key: AgentMessageOut, deps: unknown[], make: () => ViewItem): ViewItem {
  const hit = built.get(key)
  if (hit && hit.deps.length === deps.length && hit.deps.every((d, i) => d === deps[i])) {
    return hit.item
  }
  const item = make()
  built.set(key, { deps, item })
  return item
}

/** The calls each message made, in order: one record per call (`agent/calls.py`). */
function callsByMessage(detail: AgentSessionDetail): Map<string, AgentCallOut[]> {
  const out = new Map<string, AgentCallOut[]>()
  for (const c of detail.calls) out.set(c.message_id, [...(out.get(c.message_id) ?? []), c])
  for (const list of out.values()) list.sort((a, b) => a.position - b.position)
  return out
}

/** How a call reads as a step. A call not done yet runs while the turn does; the server shows
 * one whose turn ended as failed (`calls.shown_status`). */
function stepStatus(call: AgentCallOut, generating: boolean): StepStatus {
  switch (call.status) {
    case 'called':
      return generating ? 'running' : 'error'
    case 'executing':
      return 'running'
    case 'pending':
      return 'waiting'
    case 'executed':
      return 'done'
    case 'failed':
      return 'error'
    default:
      return call.status
  }
}

function stepOf(call: AgentCallOut, generating: boolean): Step {
  return {
    callId: call.call_id,
    name: call.capability,
    args: call.args,
    status: stepStatus(call, generating),
    errorCode: call.status === 'failed' ? call.error_code : null,
    proposal: call.card ? call : null,
    memory: (call.memory as RememberedMemory | null | undefined) ?? null,
    display: (call.display as StepDisplay | null | undefined) ?? null,
    changed: call.changed,
    write: call.write,
  }
}

/** The stored transcript as the conversation shows it: each answer with its calls as steps. */
export function buildItems(detail: AgentSessionDetail, generating = false): ViewItem[] {
  const made = callsByMessage(detail)
  const items: ViewItem[] = []
  let turn: AgentMessageOut[] = []
  const closeTurn = () => {
    const messages = turn
    turn = []
    if (messages.length === 0) return
    const calls = messages.flatMap((m) => made.get(m.id) ?? [])
    // The query cache keeps unchanged call objects, so these say whether anything changed.
    const deps = [...messages, ...calls, calls.length > 0 && generating]
    items.push(
      reuse(messages[0] as AgentMessageOut, deps, () =>
        assistantItem(messages, made, (c) => stepOf(c, generating)),
      ),
    )
  }
  // The divider goes before the first message of the user's the summary does not cover.
  const compaction = detail.compaction ?? null
  let summarized = compaction ? detail.messages.findIndex((m) => m.id === compaction.until) : -1
  const divide = () => {
    if (!compaction || summarized < 0) return
    summarized = -1
    items.push({
      kind: 'compacted',
      id: `compacted-${compaction.until}`,
      summary: compaction.summary,
    })
  }
  detail.messages.forEach((message, index) => {
    if (message.role === 'user') {
      const content = message.content
      if (content.every((b) => b.type === 'note')) return
      closeTurn()
      if (summarized >= 0 && index > summarized) divide()
      items.push(reuse(message, [message], () => userItem(message)))
    } else if (message.role === 'assistant') {
      turn.push(message)
    }
  })
  closeTurn()
  divide()
  return items
}

/**
 * The items being compacted now: those after the last summary, up to the message `until` (the
 * compaction's `running` event). Empty until the server says which.
 */
export function compactingItems(
  detail: AgentSessionDetail,
  items: readonly ViewItem[],
  until: string | null,
): Set<string> {
  const at = new Map(detail.messages.map((msg, i) => [msg.id, i]))
  const end = until === null ? -1 : (at.get(until) ?? -1)
  const start = detail.compaction ? (at.get(detail.compaction.until) ?? -1) : -1
  return new Set(
    items.flatMap((item) => {
      const i = at.get(item.id)
      return item.kind !== 'compacted' && i !== undefined && i > start && i <= end ? [item.id] : []
    }),
  )
}

function userItem(message: AgentMessageOut): ViewItem {
  const content = message.content
  return {
    kind: 'user',
    id: message.id,
    text: content
      .filter((b) => b.type === 'text')
      .map((b) => str(b.text))
      .join('\n'),
    references: content.flatMap((b): MessageReference[] =>
      b.type === 'skill'
        ? [{ kind: 'skill', id: str(b.name), label: str(b.label) }]
        : b.type === 'reference' && (b.kind === 'course' || b.kind === 'term' || b.kind === 'file')
          ? [{ kind: b.kind, id: str(b.id), label: str(b.label) }]
          : [],
    ),
    attachments: content
      .filter((b) => b.type === 'image_ref' || b.type === 'file_ref')
      .map((b) => ({
        id: str(b.attachment_id),
        name: str(b.name),
        kind: b.type === 'image_ref' ? 'image' : 'file',
      })),
    routine:
      content
        .filter((b) => b.type === 'routine')
        .map((b) => ({
          id: str(b.routine_id),
          title: str(b.title),
          scheduledFor: str(b.scheduled_for),
        }))[0] ?? null,
    trigger:
      content
        .filter((b) => b.type === 'trigger')
        .map((b) => (Array.isArray(b.items) ? (b.items as TriggerItem[]) : []))[0] ?? null,
    previous:
      content
        .filter((b) => b.type === 'previous_run')
        .map((b) => ({ sessionId: str(b.session_id), scheduledFor: str(b.scheduled_for) }))[0] ??
      null,
  }
}

function assistantItem(
  messages: AgentMessageOut[],
  made: Map<string, AgentCallOut[]>,
  toStep: (call: AgentCallOut) => Step,
): AssistantItem {
  const last = messages.at(-1) as AgentMessageOut
  const lastCalls = (made.get(last.id) ?? []).length > 0
  const process: ProcessEntry[] = []
  const steps: Step[] = []
  const asked: Asked[] = []
  let thinkingMs: number | null = null
  for (const message of messages) {
    const calls = made.get(message.id) ?? []
    message.content.forEach((block, index) => {
      if (block.type === 'reasoning' && str(block.text)) {
        process.push({
          kind: 'reasoning',
          key: `${message.id}-r${index}`,
          text: str(block.text),
          message: message.id,
        })
      }
    })
    const text = textOf(message)
    const questions = calls.filter((c) => c.capability === ASK_USER).map(toStep)
    if (questions.length > 0) {
      // Words said before asking lead up to the question, so they stay in view with it.
      asked.push({ key: message.id, text, questions })
    } else if (text && (message !== last || lastCalls)) {
      // Words said before calling tools ("Let me check your grades") belong to the process.
      process.push({ kind: 'text', key: `${message.id}-t`, text, message: message.id })
    }
    for (const call of calls) {
      if (call.capability === ASK_USER) continue
      const step = toStep(call)
      steps.push(step)
      process.push({ kind: 'step', key: `${message.id}-${step.callId}`, step, message: message.id })
    }
    const ms = timingOf(message)
    if (ms !== null) thinkingMs = (thinkingMs ?? 0) + ms
  }
  return {
    kind: 'assistant',
    id: (messages[0] as AgentMessageOut).id,
    lastId: last.id,
    process,
    answer: lastCalls ? '' : textOf(last),
    steps,
    asked,
    proposals: messages.flatMap((m) => (made.get(m.id) ?? []).filter((c) => c.card)),
    thinkingMs,
    interrupted: interruptedOf(messages),
  }
}

/** How the answer ended, when its last message was cut short (Continue answers on after it). */
function interruptedOf(messages: AgentMessageOut[]): Interrupted | null {
  const last = messages.findLast((m) => m.role === 'assistant')
  const block = last?.content.find((b) => b.type === 'interrupted')
  if (!block) return null
  if (block.by === 'stop') return { by: 'stop' }
  return {
    by: 'error',
    code: str(block.code),
    params: (block.params as Record<string, unknown> | undefined) ?? {},
  }
}

let lastCitations = new Map<string, Citation>()

/** Every file quoted in the conversation, by id; the same Map while they stay the same. */
export function citationsOf(detail: AgentSessionDetail): Map<string, Citation> {
  const out = new Map<string, Citation>()
  for (const call of detail.calls) {
    for (const cited of call.citations) {
      if (typeof cited.id === 'string') out.set(cited.id, cited as Citation)
    }
  }
  const same =
    out.size === lastCitations.size && [...out].every(([id, c]) => lastCitations.get(id) === c)
  if (!same) lastCitations = out
  return lastCitations
}

function now(): string {
  return new Date().toISOString()
}

function newMessage(id: string, role: AgentMessageOut['role'], content: Block[]): AgentMessageOut {
  return {
    id,
    role,
    content,
    model: null,
    input_tokens: null,
    output_tokens: null,
    created_at: now(),
  }
}

function updateMessage(
  detail: AgentSessionDetail,
  id: string,
  change: (content: Block[]) => Block[],
): AgentSessionDetail {
  if (!detail.messages.some((m) => m.id === id)) {
    // The transcript was re-read after the answer began: keep streaming into a new copy.
    return { ...detail, messages: [...detail.messages, newMessage(id, 'assistant', change([]))] }
  }
  return {
    ...detail,
    messages: detail.messages.map((m) => (m.id === id ? { ...m, content: change(m.content) } : m)),
  }
}

/** The user's message as sent, shown before the server has stored it. */
export function withUserMessage(
  detail: AgentSessionDetail,
  id: string,
  blocks: Block[],
): AgentSessionDetail {
  return { ...detail, messages: [...detail.messages, newMessage(id, 'user', blocks)] }
}

/**
 * The message sent as `pending` was stored as `stored` (the turn's `start` names it): it takes
 * that id, so it can be edited. Unchanged when it is not here. (The conversation keeps rendering
 * it under the id it was first shown with: `useChat().itemKey`.)
 */
export function withStoredId(
  detail: AgentSessionDetail,
  pending: string,
  stored: string,
): AgentSessionDetail {
  if (!detail.messages.some((m) => m.id === pending)) return detail
  return {
    ...detail,
    messages: detail.messages.map((m) => (m.id === pending ? { ...m, id: stored } : m)),
  }
}

/**
 * The message sent as `id`, with everything it carries: added, or, when the draft of a new
 * conversation already shows it (its text only), completed with the attachments uploaded to the
 * conversation meanwhile.
 */
export function withSentMessage(
  detail: AgentSessionDetail,
  id: string,
  blocks: Block[],
): AgentSessionDetail {
  if (!detail.messages.some((m) => m.id === id)) return withUserMessage(detail, id, blocks)
  return {
    ...detail,
    messages: detail.messages.map((m) => (m.id === id ? { ...m, content: blocks } : m)),
  }
}

/** A sent message the server did not take: it leaves the transcript. */
export function withoutMessage(detail: AgentSessionDetail, id: string): AgentSessionDetail {
  return { ...detail, messages: detail.messages.filter((m) => m.id !== id) }
}

/** What the server stores for what was written: skills first, then the text and references. */
export function chipBlocks(text: string, references: readonly MessageReference[]): Block[] {
  return [
    ...references.flatMap((r) =>
      r.kind === 'skill' ? [{ type: 'skill', name: r.id, label: r.label }] : [],
    ),
    ...(text ? [{ type: 'text', text }] : []),
    ...references.flatMap((r) => (r.kind === 'skill' ? [] : [{ type: 'reference', ...r }])),
  ]
}

/** A message edited by the user, before the server answers again: later messages are gone. */
export function withEditedMessage(
  detail: AgentSessionDetail,
  id: string,
  text: string,
  references: readonly MessageReference[],
): AgentSessionDetail {
  const index = detail.messages.findIndex((m) => m.id === id)
  if (index < 0) return detail
  const kept = detail.messages.slice(0, index + 1)
  const message = kept[index]
  if (!message) return detail
  const rest = message.content.filter(
    (b) => b.type !== 'skill' && b.type !== 'text' && b.type !== 'reference',
  )
  const content = [...chipBlocks(text, references), ...rest]
  const ids = new Set(kept.map((m) => m.id))
  return {
    ...detail,
    messages: kept.with(index, { ...message, content }),
    calls: detail.calls.filter((c) => ids.has(c.message_id)),
  }
}

/** Adds streamed text to the last block of that type, or starts one. */
function appendText(content: Block[], type: 'text' | 'reasoning', text: string): Block[] {
  const last = content.at(-1)
  if (last?.type === type) {
    return [...content.slice(0, -1), { ...last, text: str(last.text) + text }]
  }
  return [...content, { type, text }]
}

/** Records how long the message has been worked on; `again` replaces an earlier stop. */
function stopTimer(content: Block[], again: boolean): Block[] {
  return content.map((block) => {
    if (block.type !== 'timing' || typeof block.started !== 'number') return block
    if (typeof block.thinking_ms === 'number' && !again) return block
    return { ...block, thinking_ms: Date.now() - block.started }
  })
}

/** Applies one streamed event to the cached transcript (the server copy is re-read after). */
/**
 * Following a turn from its start (a reload, another tab): what came after the row stored before
 * the turn is dropped, as the replayed events rebuild it. Unchanged when that row is not here.
 */
export function restartFrom(detail: AgentSessionDetail, after: string | null): AgentSessionDetail {
  const at = after === null ? -1 : detail.messages.findIndex((m) => m.id === after)
  if (after !== null && at < 0) return detail
  const messages = detail.messages.slice(0, at + 1)
  const ids = new Set(messages.map((m) => m.id))
  return { ...detail, messages, calls: detail.calls.filter((c) => ids.has(c.message_id)) }
}

export function applyEvent(detail: AgentSessionDetail, event: AgentEvent): AgentSessionDetail {
  switch (event.event) {
    case 'message_start':
      if (detail.messages.some((m) => m.id === event.data.message_id)) return detail
      return {
        ...detail,
        messages: [
          ...detail.messages,
          // Times the model's work like the server does (`thinking_ms`) until it is re-read.
          newMessage(event.data.message_id, 'assistant', [{ type: 'timing', started: Date.now() }]),
        ],
      }
    case 'reasoning_delta':
      return updateMessage(detail, event.data.message_id, (content) =>
        appendText(content, 'reasoning', event.data.text),
      )
    case 'text_delta':
      return updateMessage(detail, event.data.message_id, (content) =>
        appendText(stopTimer(content, false), 'text', event.data.text),
      )
    case 'message_end':
      if (!detail.messages.some((m) => m.id === event.data.message_id)) return detail
      return updateMessage(detail, event.data.message_id, (content) => stopTimer(content, false))
    case 'call': {
      const call = event.data
      const known = detail.calls.some((c) => c.id === call.id)
      const calls = known
        ? detail.calls.map((c) => (c.id === call.id ? call : c))
        : [...detail.calls, call]
      // A step that calls tools worked until its end, words before the call included.
      const timed =
        known || !detail.messages.some((m) => m.id === call.message_id)
          ? detail
          : updateMessage(detail, call.message_id, (content) => stopTimer(content, true))
      return { ...timed, calls }
    }
    case 'title':
      return { ...detail, session: { ...detail.session, title: event.data.title } }
    case 'interrupted': {
      const { message_id: id, ...rest } = event.data
      return updateMessage(detail, id, (content) => [
        ...content.filter((b) => b.type !== 'interrupted'),
        { type: 'interrupted', ...rest },
      ])
    }
    case 'paused':
      return updateMessage(detail, event.data.message_id, (content) => [
        ...content,
        { type: 'paused', reason: event.data.reason },
      ])
    case 'start':
    case 'compaction':
    case 'error':
      return detail // the chat's state, not the transcript (`use-chat.ts`)
    default:
      // Every event the server defines is handled above; one it adds fails to compile here.
      event satisfies never
      return detail
  }
}

/** Why the conversation's last answer paused, when the turn can be continued. */
export function pausedReason(detail: AgentSessionDetail): PauseReason | null {
  const block = detail.messages.at(-1)?.content.find((b) => b.type === 'paused')
  return block?.reason === 'loop' ? block.reason : null
}

/** The index of the user's last own message (notes Semestra added are not theirs). */
export function lastTypedUser(messages: AgentSessionDetail['messages']): number {
  return messages.findLastIndex(
    (m) => m.role === 'user' && m.content.some((b) => b.type !== 'note'),
  )
}
