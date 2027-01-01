import type { ItemOut } from '@semestra/api-client'
import type { JSONContent } from '@tiptap/core'
import { SquarePen, X } from 'lucide-react'
import { useState } from 'react'
import { useUiPref } from '@/app/ui-pref'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Spinner } from '@/ui/spinner'
import { conversationDrafts } from '../drafts'
import { chipNode, type MessageReference } from '../prompt'
import { usePageScope, useProgramEntities } from '../scope'
import { useSessionInfo } from '../session'
import { Conversation } from './Conversation'
import { sessionTitle } from './SessionList'
import type { PromptStarter } from './SuggestionChips'

const draftKey = (itemId: string) => `file:${itemId}`

/**
 * Starting points about the file. The question says "this file" and carries the file as its
 * reference, so the file is neither written into the message a second time nor its title.
 */
function starters(file: MessageReference): PromptStarter[] {
  return [
    {
      key: 'summary',
      label: m.assistant_file_starter_summary(),
      text: m.assistant_file_starter_summary_prompt(),
      references: [file],
    },
    {
      key: 'concepts',
      label: m.assistant_file_starter_concepts(),
      text: m.assistant_file_starter_concepts_prompt(),
      references: [file],
    },
    {
      key: 'practice',
      label: m.assistant_file_starter_practice(),
      text: m.assistant_file_starter_practice_prompt(),
      references: [file],
    },
  ]
}

/**
 * Sem beside a file in its preview (`files.previewPanels`, M12 §6.1): the conversation last
 * started here for this file, or a new one whose input starts with the file referenced and
 * starting points about it. Which conversation that is lives in UI state
 * (`assistant.file_session.<item_id>`, removed with the file), so it is the same after a reload
 * and on other devices; conversations elsewhere that mention the file stay where they are.
 * Source chips of this file in the answers turn the preview to their page.
 */
export default function FilePanel({
  item,
  programId,
  focusInput,
  question,
  onQuestionTaken,
  onClose,
}: {
  item: ItemOut
  programId: string
  /** The user opened the panel just now: the caret goes to its input. */
  focusInput: boolean
  /** Asked from the preview's find field: sent in this conversation. */
  question?: { text: string; key: number } | null
  /** The question has been sent (or dropped): it is not to be asked again. */
  onQuestionTaken?: () => void
  onClose: () => void
}) {
  // The server's value, not one kept from the last visit: a question from the find field is sent
  // in the conversation it names, and a new conversation replaces it (`onCreated`).
  const [stored, setStored, loaded] = useUiPref<string | null>('assistant.file_session', null, {
    scope: item.id,
  })
  const query = useSessionInfo(stored)
  // A conversation deleted since (from the history) leaves a new one here.
  const sessionId = query.isError ? null : stored
  // Changes when a new conversation starts, so the conversation below starts over.
  const [view, setView] = useState(0)
  const pageScope = usePageScope({ kind: 'course', programId, courseId: item.course_id })
  const session = query.data
  // A new conversation works in the term of the file's course, so it waits for the courses.
  const { loading } = useProgramEntities(programId)
  const file: MessageReference = { kind: 'file', id: item.id, label: item.display_name }
  const initialDoc: JSONContent = {
    type: 'doc',
    content: [{ type: 'paragraph', content: [chipNode(file), { type: 'text', text: ' ' }] }],
  }

  return (
    <section aria-label={m.assistant_name()} className="flex min-h-0 flex-1 flex-col bg-background">
      <header className="flex h-10 shrink-0 items-center gap-0.5 border-b px-2">
        <h2 className="min-w-0 flex-1 truncate px-1.5 text-sm font-medium">
          {session ? sessionTitle(session) : m.assistant_name()}
        </h2>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={m.assistant_new()}
          onClick={() => {
            conversationDrafts.forget(draftKey(item.id))
            setStored(null)
            setView(view + 1)
            onQuestionTaken?.()
          }}
        >
          <SquarePen />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={m.assistant_file_panel_close()}
          onClick={onClose}
        >
          <X />
        </Button>
      </header>
      {/* Which conversation to show is known once it has been read (or found gone). */}
      {!loaded || (sessionId === null ? loading : query.isPending) ? (
        <div className="flex flex-1 items-center justify-center">
          <Spinner />
        </div>
      ) : (
        <Conversation
          key={view}
          sessionId={sessionId}
          pageScope={pageScope}
          draftKey={draftKey(item.id)}
          initialDoc={initialDoc}
          starters={starters(file)}
          emptyDescription={m.assistant_file_empty_description()}
          onCreated={setStored}
          focusInput={focusInput}
          // The find field's question is about this file, as the starting points are.
          question={question ? { ...question, references: [file] } : question}
          onQuestionTaken={onQuestionTaken}
        />
      )}
    </section>
  )
}
