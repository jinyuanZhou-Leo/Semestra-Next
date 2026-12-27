import { useRouter } from '@tanstack/react-router'
import { History, Maximize2, SquarePen, X } from 'lucide-react'
import { useState } from 'react'
import { useCommandContext } from '@/app/commands/context'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/ui/popover'
import { usePageScope } from '../scope'
import { panel, usePanel } from '../store'
import { useSessionInfo } from '../session'
import { Conversation } from './Conversation'
import { ArchivedMark, SessionList, sessionTitle } from './SessionList'

/** The assistant docked on the right (M12 §6.1): one conversation, its history, new, expand. */
export function AssistantPanel() {
  const state = usePanel()
  const ctx = useCommandContext()
  const router = useRouter()
  const [historyOpen, setHistoryOpen] = useState(false)
  const pageScope = usePageScope(ctx.scope)
  const session = useSessionInfo(state.sessionId).data
  const title = session ? sessionTitle(session) : m.assistant_name()

  return (
    <aside
      aria-label={m.assistant_name()}
      className="flex h-full min-w-0 flex-col bg-background contain-strict"
    >
      <header
        data-window-bar
        className="flex h-10 shrink-0 items-center gap-0.5 border-b px-2 app-window:h-(--window-bar) app-window:pr-[calc(0.5rem+var(--titlebar-right))]"
      >
        <h2 className="flex min-w-0 flex-1 items-center gap-1 px-1.5 text-sm font-medium">
          <span className="truncate">{title}</span>
          {session?.archived_at ? <ArchivedMark /> : null}
        </h2>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={m.assistant_new()}
          onClick={() => panel.show(null)}
        >
          <SquarePen />
        </Button>
        <Popover open={historyOpen} onOpenChange={setHistoryOpen}>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={m.assistant_history()}
            render={<PopoverTrigger />}
          >
            <History />
          </Button>
          <PopoverContent align="end" className="flex h-96 w-72 flex-col p-2">
            <SessionList
              activeId={state.sessionId}
              onSelect={(id) => {
                panel.show(id)
                setHistoryOpen(false)
              }}
              onRoutines={
                ctx.programId
                  ? () => {
                      setHistoryOpen(false)
                      panel.close()
                      router.history.push(`/p/${ctx.programId}/assistant/routines`)
                    }
                  : undefined
              }
            />
          </PopoverContent>
        </Popover>
        {ctx.programId ? (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={m.assistant_expand()}
            onClick={() => {
              panel.close()
              const base = `/p/${ctx.programId}/assistant`
              router.history.push(state.sessionId ? `${base}/${state.sessionId}` : base)
            }}
          >
            <Maximize2 />
          </Button>
        ) : null}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={m.assistant_close()}
          onClick={() => panel.close()}
        >
          <X />
        </Button>
      </header>
      <Conversation
        key={state.view}
        sessionId={state.sessionId}
        pageScope={pageScope}
        onCreated={(id) => panel.created(id)}
        question={state.question}
        onQuestionTaken={() => panel.takeQuestion()}
        focusInput
      />
    </aside>
  )
}
