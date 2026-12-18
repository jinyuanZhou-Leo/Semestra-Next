import {
  type AgentModelChoice,
  type AgentScope,
  type AgentSessionDetail,
  agentSessionCreate,
  agentSessionStop,
} from '@semestra/api-client'
import { agentSessionGetQueryKey } from '@semestra/api-client/react-query'
import { type QueryClient, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { invalidateOperations, toApiError } from '@/app/api'
import { refreshed } from '@/app/refreshed'
import { randomId } from '@/lib/random-id'
import { preloadMarkdown } from './components/Markdown'
import { MEMORY_QUERIES } from './memory'
import { sessionQueryOptions } from './session'
import type { MessageReference } from './prompt'
import { type AgentEvent, followAgent, streamAgent } from './stream'
import {
  applyEvent,
  lastTypedUser,
  restartFrom,
  chipBlocks,
  withEditedMessage,
  withoutMessage,
  withSentMessage,
  withStoredId,
  withUserMessage,
} from './transcript'

export type ChatError = { code: string; params: Record<string, unknown> }

export type SendInput = {
  text: string
  attachmentIds?: string[]
  /** Skills, courses, terms and files picked with `/` and `@`, written in the text. */
  references?: MessageReference[]
  /** Where a new conversation works. */
  scope?: AgentScope | null
  /** A new conversation that neither reads nor writes memories. */
  temporary?: boolean
  /** The model a new conversation answers with; null follows the AI settings. */
  model?: AgentModelChoice | null
}

export type Decision = {
  proposalId: string
  decision: 'approve' | 'reject' | 'edit' | 'answer'
  args?: Record<string, unknown>
  /** The reply to a question (`answer`). */
  answer?: string
  remember?: boolean
  reason?: string
  /** The choices on the card's conflicts: key → keep what is there. */
  keep?: Record<string, boolean>
}

const LIST_QUERIES = ['agentSessionList']
const RECONNECT_TRIES = 3
const FOLLOW_AGAIN_MAX = 20 // turns in a row this page follows without a reload

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

type OnEvent = (event: AgentEvent) => void
type OnId = (id: string) => void

/**
 * One streaming request; never throws. `started` is false when it failed before the turn. A
 * connection lost mid-turn is picked up again after the last event seen: the turn runs on the
 * server whether or not anyone listens.
 */
async function streamTurn(
  start: (onEvent: OnEvent, onId: OnId) => Promise<unknown>,
  follow: (lastEventId: string | null, onEvent: OnEvent, onId: OnId) => Promise<unknown>,
  handle: OnEvent,
  signal: AbortSignal,
): Promise<{ started: boolean; error: ChatError | null }> {
  let started = false
  let lastId: string | null = null
  const onEvent = (event: AgentEvent) => {
    started = true
    handle(event)
  }
  const onId = (id: string) => {
    started = true
    lastId = id
  }
  try {
    await start(onEvent, onId)
    return { started, error: null }
  } catch (err) {
    if (signal.aborted) return { started, error: null }
    const apiError = toApiError(err)
    if (!started || apiError.status !== 0) {
      return { started, error: { code: apiError.code, params: apiError.params } }
    }
  }
  for (let attempt = 1; attempt <= RECONNECT_TRIES; attempt++) {
    await wait(500 * attempt)
    if (signal.aborted) break
    try {
      await follow(lastId, onEvent, onId)
      return { started, error: null } // Done, or the turn already ended (re-read below).
    } catch {
      // Still offline: try again.
    }
  }
  return { started, error: signal.aborted ? null : { code: 'network', params: {} } }
}

/**
 * Applies events to the conversation's cache entry at most once a frame: a long answer streams
 * many small deltas, and each change re-renders the transcript.
 */
function batcher(apply: (events: AgentEvent[]) => void) {
  let queued: AgentEvent[] = []
  let frame: number | null = null
  const flush = () => {
    if (frame !== null) cancelAnimationFrame(frame)
    frame = null
    if (queued.length === 0) return
    const events = queued
    queued = []
    apply(events)
  }
  return {
    push(event: AgentEvent) {
      queued.push(event)
      frame ??= requestAnimationFrame(flush)
    },
    flush,
  }
}

const keyOf = (id: string) => agentSessionGetQueryKey({ path: { id } })

type CompactionStatus = 'running' | 'done' | 'skipped'

/** Older turns being summarized, up to the message `until` once the server says which. */
type Compaction = { until: string | null }

function compactionOf(status: CompactionStatus, until: string | null): Compaction | null {
  return status === 'running' ? { until } : null
}

// Conversations whose turn this page already streams: the panel and the full page share the
// cache entry, so only one of them may apply the events.
const streaming = new Set<string>()

/**
 * Applies a turn's events to the conversation; `restart` when following it from its start.
 * `failure()` is how the turn failed when the answer does not say so itself: the server marks the
 * answer (`interrupted`) right after an error it can store.
 */
function eventHandler(
  queryClient: QueryClient,
  id: string,
  restart: boolean,
  onCompaction: (status: CompactionStatus, until: string | null) => void,
  sent: { id: string; onStored: (stored: string) => void } | null = null,
) {
  let failed: ChatError | null = null
  const apply = (d: AgentSessionDetail, event: AgentEvent) => {
    if (event.event !== 'start') return applyEvent(d, event)
    if (restart) return restartFrom(d, event.data.after)
    // The message this turn sends was stored just before the turn: it is the row `start` names.
    return sent && event.data.after ? withStoredId(d, sent.id, event.data.after) : d
  }
  const batch = batcher((events) =>
    queryClient.setQueryData<AgentSessionDetail>(keyOf(id), (current) =>
      current ? events.reduce(apply, current) : current,
    ),
  )
  const onEvent = (event: AgentEvent) => {
    if (event.event === 'error') {
      failed = event.data
      return
    }
    if (event.event === 'interrupted') failed = null
    if (event.event === 'compaction') {
      onCompaction(event.data.status, event.data.until ?? null)
      return
    }
    if (event.event === 'start' && sent && event.data.after) sent.onStored(event.data.after)
    batch.push(event)
    if (event.event === 'title') void invalidateOperations(queryClient, LIST_QUERIES)
    if (event.event === 'call' && event.data.memory) {
      void invalidateOperations(queryClient, MEMORY_QUERIES)
    }
  }
  return { onEvent, flush: batch.flush, failure: () => failed }
}

/**
 * After a turn: the server copy replaces the streamed one. Waited for (`refreshed`, bounded):
 * what follows reads it (whether another turn began).
 */
function settle(queryClient: QueryClient, id: string) {
  invalidateOperations(queryClient, LIST_QUERIES)
  return refreshed(queryClient, { queryKey: keyOf(id) })
}

export function emptyDetail(session: AgentSessionDetail['session']): AgentSessionDetail {
  return { session, messages: [], calls: [], attachments: [], generating: false }
}

/** What a new conversation shows before the server has created it. */
function draftSession(input: SendInput): AgentSessionDetail['session'] {
  const at = new Date().toISOString()
  return {
    id: '',
    title: null,
    program_id: input.scope?.program_id ?? null,
    scope: input.scope ?? null,
    model: input.model ?? null,
    pinned: false,
    temporary: input.temporary ?? false,
    created_at: at,
    updated_at: at,
    archived_at: null,
  }
}

/** The first message of a new conversation, until the conversation exists. */
type FirstSend = { id: string; detail: AgentSessionDetail }

/**
 * One conversation: its transcript (the server copy, with streamed events applied as they
 * arrive) and the actions that start a turn. A new conversation is created on the first send:
 * its first message and "Thinking" show at once, from a draft of the conversation, and the
 * conversation's cache entry (holding that message) takes over once it is created.
 */
export function useChat(sessionId: string | null, onCreated: (id: string) => void) {
  const queryClient = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ChatError | null>(null)
  // A turn's own compaction, or one the user asked for.
  const [compaction, setCompaction] = useState<Compaction | null>(null)
  const stopped = useRef(false)
  const controller = useRef<AbortController | null>(null)
  // The conversation this hook creates on the first upload or send: one request at a time,
  // and the key makes the server return the same conversation if two get through anyway.
  const creating = useRef<Promise<string> | null>(null)
  const [clientKey] = useState(randomId)
  const sending = useRef(false)
  // The conversation created here, shown before `sessionId` names it (the page's URL follows).
  const [created, setCreated] = useState<string | null>(null)
  const [firstSend, setFirstSend] = useState<FirstSend | null>(null)
  // The same, for the creation to put into the conversation when it is done.
  const firstSent = useRef<FirstSend | null>(null)
  // Stop pressed while the first send waits for its conversation.
  const cancelFirst = useRef<(() => void) | null>(null)
  // The id each message sent from here was first shown with, by the id the server gave it: its
  // React key, so the bubble is not mounted again when it is renamed or re-read.
  const [shownAs, setShownAs] = useState<Readonly<Record<string, string>>>({})
  const shownId = sessionId ?? created

  const detail = useQuery(sessionQueryOptions(shownId))
  const data = detail.data ?? (shownId === null ? firstSend?.detail : undefined)

  /**
   * Runs one streaming request; false when it failed before the turn started. `onCompaction`
   * also hears how a compaction went.
   */
  async function run(
    id: string,
    path: string,
    body: unknown,
    onCompaction?: (status: CompactionStatus) => void,
    sent: string | null = null,
  ): Promise<boolean> {
    setBusy(true)
    setError(null)
    const abort = new AbortController()
    controller.current = abort
    const { onEvent, flush, failure } = eventHandler(
      queryClient,
      id,
      false,
      (status, until) => {
        setCompaction(compactionOf(status, until))
        onCompaction?.(status)
      },
      sent === null
        ? null
        : {
            id: sent,
            onStored: (stored) =>
              setShownAs((current) => ({ ...current, [stored]: current[sent] ?? sent })),
          },
    )
    streaming.add(id)
    const result = await streamTurn(
      (handle, onId) => streamAgent(path, body, handle, onId, abort.signal),
      (lastId, handle, onId) => followAgent(id, lastId, handle, onId, abort.signal),
      onEvent,
      abort.signal,
    )
    flush()
    streaming.delete(id)
    const failed = result.error ?? failure()
    if (failed) setError(failed)
    controller.current = null
    // Not "someone else's turn" for the moment until the server copy is re-read; a message the
    // server refused leaves at once (it goes back into the input).
    queryClient.setQueryData<AgentSessionDetail>(keyOf(id), (current) => {
      if (!current) return current
      const kept = sent && !result.started ? withoutMessage(current, sent) : current
      return { ...kept, generating: false }
    })
    setBusy(false)
    setCompaction(null)
    await settle(queryClient, id)
    return result.started
  }

  // A turn this page did not start (another tab, or one running before a reload): follow it.
  const othersTurn = Boolean(detail.data?.generating) && !busy
  useEffect(() => {
    if (!othersTurn || sessionId === null || streaming.has(sessionId)) return
    const abort = new AbortController()
    streaming.add(sessionId)
    const follow = (attempt: number, round = 1): Promise<void> => {
      const { onEvent, flush, failure } = eventHandler(
        queryClient,
        sessionId,
        true,
        (status, until) => setCompaction(compactionOf(status, until)),
      )
      return followAgent(sessionId, null, onEvent, () => {}, abort.signal).then(
        async () => {
          flush()
          const failed = failure()
          if (failed) setError(failed)
          setCompaction(null)
          if (abort.signal.aborted) return
          await settle(queryClient, sessionId)
          // Another turn began as this one ended (a card decided in another tab): follow it
          // too; `othersTurn` stays true, so the effect would not run again by itself.
          // `settle` waits 1 s at most: when the server copy has not come by then (slow, or
          // offline and paused), the cache still holds the streamed copy, which cannot say. Follow
          // again then too: with no turn running, the stream ends at once and this settles
          // again, at most `FOLLOW_AGAIN_MAX` rounds; a turn running is never missed.
          const key = keyOf(sessionId)
          const known = queryClient.getQueryState(key)?.fetchStatus === 'idle'
          const again = queryClient.getQueryData<AgentSessionDetail>(key)
          if ((!known || again?.generating) && round < FOLLOW_AGAIN_MAX) {
            await wait(300)
            if (!abort.signal.aborted) await follow(1, round + 1)
          }
        },
        async (err: unknown) => {
          flush()
          if (abort.signal.aborted) return
          // Offline: try again in a moment, from the start. Anything else (signed out, the
          // conversation deleted) or still offline after a while: show what is stored.
          if (toApiError(err).status !== 0 || attempt >= RECONNECT_TRIES) {
            void settle(queryClient, sessionId)
            return
          }
          await wait(2000)
          if (!abort.signal.aborted) await follow(attempt + 1, round)
        },
      )
    }
    void follow(1).finally(() => {
      if (!abort.signal.aborted) streaming.delete(sessionId)
    })
    return () => {
      abort.abort()
      streaming.delete(sessionId)
    }
  }, [othersTurn, sessionId, queryClient])

  async function createSession(
    scope: AgentScope | null | undefined,
    temporary: boolean,
    model: AgentModelChoice | null | undefined,
  ): Promise<string> {
    const { data } = await agentSessionCreate({
      body: {
        ...(scope ? { scope } : {}),
        client_key: clientKey,
        ...(temporary ? { temporary } : {}),
        ...(model ? { model } : {}),
      },
      throwOnError: true,
    })
    // With the first message already in it (also when an upload started the creation), so the
    // conversation takes the draft's place as is.
    const first = firstSent.current
    firstSent.current = null
    queryClient.setQueryData(
      keyOf(data.id),
      first ? { ...first.detail, session: data } : emptyDetail(data),
    )
    setCreated(data.id)
    setFirstSend(null)
    onCreated(data.id)
    return data.id
  }

  function ensureSession(
    scope: AgentScope | null | undefined,
    temporary = false,
    model: AgentModelChoice | null = null,
  ): Promise<string> {
    if (shownId) return Promise.resolve(shownId)
    if (!creating.current) {
      creating.current = createSession(scope, temporary, model).catch((err: unknown) => {
        creating.current = null
        throw err
      })
    }
    return creating.current
  }

  async function send(input: SendInput): Promise<boolean> {
    // A second Enter or click before the first send has started its turn.
    if (sending.current) return false
    sending.current = true
    // The answer needs the renderer, if the conversation has not loaded it yet.
    void preloadMarkdown()
    // `.finally` rather than try/finally, which the React Compiler cannot lower.
    return sendOnce(input).finally(() => {
      sending.current = false
    })
  }

  async function sendOnce(input: SendInput): Promise<boolean> {
    setBusy(true)
    setError(null)
    stopped.current = false
    const pending = `pending-${Date.now()}`
    const typed = chipBlocks(input.text.trim(), input.references ?? [])
    // A new conversation shows the message (and "Thinking") while it is created, not after.
    if (shownId === null) {
      const first = {
        id: pending,
        detail: withUserMessage(emptyDetail(draftSession(input)), pending, typed),
      }
      firstSent.current = first
      setFirstSend(first)
    }
    const cancelled = new Promise<null>((resolve) => {
      cancelFirst.current = () => resolve(null)
    })
    const id = await Promise.race([
      ensureSession(input.scope, input.temporary, input.model).catch((err: unknown) => {
        // A creation that fails after the user pressed Stop is not an error: the send is cancelled.
        if (!stopped.current) {
          const apiError = toApiError(err)
          setError({ code: apiError.code, params: apiError.params })
        }
        return null
      }),
      cancelled,
    ])
    cancelFirst.current = null
    if (id === null || stopped.current) {
      // Not created (offline, the server failing), or stopped before the turn: nothing was sent,
      // so the message goes back into the input. A conversation still being created arrives
      // empty.
      firstSent.current = null
      setFirstSend(null)
      if (id !== null) {
        queryClient.setQueryData<AgentSessionDetail>(keyOf(id), (current) =>
          current ? withoutMessage(current, pending) : undefined,
        )
      }
      setBusy(false)
      return false
    }
    const blocks: Record<string, unknown>[] = [...typed]
    const attachments = queryClient.getQueryData<AgentSessionDetail>(keyOf(id))?.attachments ?? []
    for (const attId of input.attachmentIds ?? []) {
      const att = attachments.find((a) => a.id === attId)
      blocks.push({
        type: att?.kind === 'image' ? 'image_ref' : 'file_ref',
        attachment_id: attId,
        name: att?.name ?? '',
      })
    }
    // Already there (its text) when this send created the conversation.
    queryClient.setQueryData<AgentSessionDetail>(keyOf(id), (current) =>
      current ? withSentMessage(current, pending, blocks) : undefined,
    )
    return run(
      id,
      `/agent/sessions/${id}/messages`,
      {
        text: input.text,
        attachment_ids: input.attachmentIds ?? [],
        references: input.references ?? [],
      },
      undefined,
      pending,
    )
  }

  function decide(decisions: Decision[]) {
    if (!shownId || decisions.length === 0) return Promise.resolve(false)
    const body = (d: Decision) => ({
      decision: d.decision,
      args: d.args ?? null,
      remember: d.remember ?? false,
      reason: d.reason ?? null,
      answer: d.answer ?? null,
      keep: d.keep ?? null,
    })
    const [first] = decisions
    if (decisions.length === 1 && first) {
      return run(
        shownId,
        `/agent/sessions/${shownId}/proposals/${first.proposalId}:decide`,
        body(first),
      )
    }
    return run(shownId, `/agent/sessions/${shownId}/proposals:decide`, {
      decisions: decisions.map((d) => ({ proposal_id: d.proposalId, ...body(d) })),
    })
  }

  function regenerate(messageId: string) {
    if (!shownId) return Promise.resolve(false)
    queryClient.setQueryData<AgentSessionDetail>(keyOf(shownId), (current) => {
      if (!current) return current
      const lastUser = lastTypedUser(current.messages)
      return {
        ...current,
        messages: current.messages.slice(0, lastUser + 1),
        regenerable: null,
      }
    })
    return run(shownId, `/agent/sessions/${shownId}/messages/${messageId}:regenerate`, {})
  }

  /** Picks a paused turn up again, with a fresh tool-call budget. */
  function resume() {
    if (!shownId) return Promise.resolve(false)
    return run(shownId, `/agent/sessions/${shownId}:continue`, {})
  }

  /**
   * Answers again after an error cut the last answer short: in its place when nothing in it
   * changed data, otherwise on from where it stopped (what it did is kept).
   */
  function retry(messageId: string, regenerable: boolean) {
    return regenerable ? regenerate(messageId) : resume()
  }

  /** Replaces the text of a sent message; everything after it is dropped and answered again. */
  function edit(messageId: string, text: string, references: MessageReference[]) {
    if (!shownId) return Promise.resolve(false)
    queryClient.setQueryData<AgentSessionDetail>(keyOf(shownId), (current) =>
      current ? withEditedMessage(current, messageId, text.trim(), references) : current,
    )
    return run(shownId, `/agent/sessions/${shownId}/messages/${messageId}:edit`, {
      text,
      references,
    })
  }

  /**
   * Summarizes the turns before the last message now, keeping `focus` in particular. `skipped`:
   * there was nothing to compact yet.
   */
  async function compact(focus: string): Promise<'done' | 'skipped' | 'stopped' | 'failed'> {
    if (!shownId) return 'failed'
    stopped.current = false
    let skipped = false
    setCompaction({ until: null })
    const started = await run(shownId, `/agent/sessions/${shownId}:compact`, { focus }, (s) => {
      if (s === 'skipped') skipped = true
    })
    if (!started) return 'failed'
    if (stopped.current) return 'stopped'
    return skipped ? 'skipped' : 'done'
  }

  async function stop() {
    stopped.current = true
    // The first send is still waiting for its conversation: it does not start the turn.
    if (cancelFirst.current) {
      cancelFirst.current()
      return
    }
    if (!shownId) return
    try {
      await agentSessionStop({ path: { id: shownId }, throwOnError: true })
    } catch {
      // The server is not answering here (e.g. it already finished): drop the stream.
      controller.current?.abort()
    }
  }

  const generating = busy || Boolean(data?.generating)
  return {
    detail: data,
    loading: shownId !== null && detail.isPending,
    loadError: detail.error,
    busy,
    generating,
    compacting: compaction !== null,
    compactingUntil: compaction?.until ?? null,
    error,
    clearError: () => setError(null),
    ensureSession,
    send,
    decide,
    regenerate,
    resume,
    retry,
    edit,
    compact,
    stop,
    /** The React key of a message's item: the id it was first shown with. */
    itemKey: (id: string) => shownAs[id] ?? id,
  }
}
