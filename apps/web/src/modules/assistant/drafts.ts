import type { AgentModelChoice } from '@semestra/api-client'
import type { JSONContent } from '@tiptap/core'
import type { PendingAttachment } from './components/Composer'

/**
 * The key of a Program's conversation not created yet (the panel and the page share it). Per
 * Program, since its `@` references name that Program's terms and courses.
 */
export function newConversationKey(programId: string | null | undefined): string {
  return `new:${programId ?? ''}`
}

/**
 * What the user has prepared in a conversation but not sent (M12 §6.1): the input's text, the
 * attached files and, while the conversation is new, its model and whether it is temporary.
 * It belongs to the conversation, not to the component showing it, so closing the panel, opening
 * settings, going to another page or moving between the panel and the page keeps it.
 */
export type Draft = {
  doc?: JSONContent | null
  attachments?: readonly PendingAttachment[]
  model?: AgentModelChoice | null
  temporary?: boolean
}

/** What was sent and did not go through: the input's text, or the files. */
export type Unsent = Pick<Draft, 'doc' | 'attachments'>

const drafts = new Map<string, Draft>()
// The conversations on screen, which take back themselves what could not be sent from them.
const shown = new Map<string, (unsent: Unsent) => void>()

/** `first`, then what is written in `next`, if anything. */
export function joinDocs(
  first: JSONContent | null | undefined,
  next: JSONContent | null | undefined,
): JSONContent | null {
  const written = next?.content?.some((node) => node.content?.length) ?? false
  if (!first || !written) return first ?? next ?? null
  return { ...first, content: [...(first.content ?? []), ...(next?.content ?? [])] }
}

export const conversationDrafts = {
  get: (key: string): Draft => drafts.get(key) ?? {},
  update(key: string, patch: Draft) {
    drafts.set(key, { ...drafts.get(key), ...patch })
  },
  /** The new conversation (`from`) was created: what was prepared in it now belongs to `id`. */
  created(from: string, id: string) {
    const draft = drafts.get(from)
    drafts.delete(from)
    if (draft) drafts.set(id, { ...drafts.get(id), ...draft })
    const show = shown.get(from)
    if (show) shown.set(id, show)
  },
  /**
   * Puts back what could not be sent, before anything prepared since. The conversation may have
   * left the screen after sending, or be shown by another component by now.
   */
  giveBack(key: string, { doc, attachments }: Unsent) {
    const show = shown.get(key)
    if (show) {
      show({ doc, attachments })
      return
    }
    const draft = drafts.get(key)
    drafts.set(key, {
      ...draft,
      doc: joinDocs(doc, draft?.doc),
      attachments: [...(attachments ?? []), ...(draft?.attachments ?? [])],
    })
  },
  /** The conversation is on screen and takes back itself what could not be sent. */
  show(key: string, take: (unsent: Unsent) => void): () => void {
    shown.set(key, take)
    return () => {
      // Under the id too, when the conversation was created meanwhile.
      for (const [at, taking] of shown) if (taking === take) shown.delete(at)
    }
  },
  forget(key: string) {
    drafts.delete(key)
  },
  /** Tests start without drafts. */
  reset() {
    drafts.clear()
  },
}
