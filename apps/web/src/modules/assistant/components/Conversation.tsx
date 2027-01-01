import {
  type AgentAttachmentOut,
  type AgentModelChoice,
  type AgentScope,
  type AgentSessionDetail,
  agentAttachmentDelete,
  agentAttachmentUpload,
  agentSessionUpdate,
} from '@semestra/api-client'
import {
  agentSessionGetQueryKey,
  agentSessionMarkSeenMutation,
  settingsValueGetOptions,
} from '@semestra/api-client/react-query'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { JSONContent } from '@tiptap/core'
import { useDropzone } from 'react-dropzone'
import { toast } from 'sonner'
import { Link } from '@tanstack/react-router'
import {
  Brain,
  CalendarClock,
  Check,
  ChevronDown,
  CircleAlert,
  CircleStop,
  Copy,
  FileText,
  ImageIcon,
  MessageCircle,
  MessageCircleDashed,
  MessageSquareText,
  Minimize2,
  Pencil,
  Play,
  RotateCcw,
  X,
  Zap,
} from 'lucide-react'
import {
  type RefObject,
  Suspense,
  memo,
  startTransition,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from 'react'
import { useSettingsDialog } from '@/app/settings/use-settings-dialog'
import { USAGE_LIMIT_CODE, UsageLimitNotice } from '@/components/AiRequired'
import { FileDropOverlay } from '@/components/FileDropOverlay'
import { useAiStatus } from '@/hooks/use-ai-status'
import { useCopy } from '@/hooks/use-copy'
import { errorMessage, toastError } from '@/lib/errors'
import { cn } from '@/lib/utils'
import { useProgramTimezone } from '@/modules/academics/queries'
import { whenIdleToRender, whenSettled } from '@/lib/when-settled'
import { HolidayGreeting } from '@/modules/academics/holidays/HolidayGreeting'
import { useHoliday } from '@/modules/academics/holidays/use-holiday'
import { m } from '@/paraglide/messages'
import {
  Attachment,
  AttachmentContent,
  AttachmentGroup,
  AttachmentMedia,
  AttachmentTitle,
} from '@/ui/attachment'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/ui/collapsible'
import { Bubble, BubbleContent } from '@/ui/bubble'
import { Button } from '@/ui/button'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/ui/empty'
import { InputGroup, InputGroupAddon, InputGroupButton } from '@/ui/input-group'
import { Message, MessageContent, MessageFooter } from '@/ui/message'
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
  useMessageScroller,
} from '@/ui/message-scroller'
import { Separator } from '@/ui/separator'
import { Skeleton } from '@/ui/skeleton'
import { Spinner } from '@/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/tooltip'
import { Toggle } from '@/ui/toggle'
import { Trace, TraceIcon, TraceLine, TraceTitle } from '@/ui/trace'
import { conversationDrafts, joinDocs, newConversationKey, type Unsent } from '../drafts'
import {
  EMPTY_PROMPT,
  type MessageReference,
  type PromptValue,
  promptDoc,
  readPrompt,
  segments,
} from '../prompt'
import { useProgramEntities } from '../scope'
import { wallDay, wallTime } from '../routines/schedule'
import { triggerCount } from '../routines/trigger'
import { TriggerChips } from '../routines/TriggerChips'
import {
  buildItems,
  citationsOf,
  compactingItems,
  pausedReason,
  type ViewItem,
} from '../transcript'
import type { Interrupted } from '../stream'
import { type ChatError, useChat } from '../use-chat'
import { AttachmentSaveMenu } from './AttachmentSaveMenu'
import {
  Composer,
  type ComposerHandle,
  type ComposerSubmit,
  type PendingAttachment,
} from './Composer'
import { Markdown, preloadMarkdown } from './Markdown'
import { PromptEditor, type PromptEditorHandle } from './PromptEditor'
import { ChipCourses, FileRefChip, RefChip } from './RefChip'
import { AskedBlock } from './Asked'
import { Reveal, SmoothHeight, Swap } from './motion'
import { PendingDock } from './PendingDock'
import { Remembered } from './Remembered'
import { type PromptStarter, PromptStarters, SuggestionChips } from './SuggestionChips'
import { Receipts } from './Receipts'
import { Thinking } from './Steps'

const MAX_ATTACHMENTS = 10

/** The same words and references, whatever spaces are around them. */
function samePrompt(a: PromptValue, b: PromptValue): boolean {
  const refs = (p: PromptValue) => p.references.map((r) => `${r.kind}:${r.id}`).join(' ')
  return a.text.trim() === b.text.trim() && refs(a) === refs(b) && a.compact === b.compact
}
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
/** A long conversation opens with this many items; scrolling up renders more, as many again. */
const FIRST_SHOWN = 20
const NO_CITATIONS: ReturnType<typeof citationsOf> = new Map()
const NO_ATTACHMENTS: readonly AgentAttachmentOut[] = []

/**
 * One look for every action under a message, the user's and Sem's: the same button size, the same
 * icon size and weight, so a copy icon and a retry icon sit as a matching pair.
 */
const MESSAGE_ACTION = 'text-muted-foreground [&_svg:not([class*="size-"])]:size-4'

function CopyAction({ text }: { text: string }) {
  const { copied, copy } = useCopy()
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      className={MESSAGE_ACTION}
      aria-label={copied ? m.common_copied() : m.common_copy()}
      onClick={() => copy(text)}
    >
      {/* lucide's Copy fills more of its box than the other icons; 15px makes the pair look even.
          Check takes the same size so the icon does not jump when copying succeeds. Revisit when
          the icon or lucide changes. */}
      {copied ? <Check className="size-[15px]" /> : <Copy className="size-[15px]" />}
    </Button>
  )
}

/** Shown on hover (or keyboard focus); `always` for the latest answer. */
const hoverActions =
  'opacity-0 transition-opacity group-hover/message:opacity-100 group-focus-within/message:opacity-100'

/**
 * A user's message. Rows are `memo`: their props are the item from the transcript (kept as is
 * while nothing in it changes, `buildItems`), plain values and the shared actions, so while an
 * answer streams only that answer renders again.
 */
const UserMessage = memo(function UserMessage({
  item,
  programId,
  scope,
  attachments,
  canEdit,
  replacesLater,
  onEdit,
}: {
  item: Extract<ViewItem, { kind: 'user' }>
  programId: string | undefined
  /** Where the conversation works: the courses its attachments can be saved to. */
  scope: AgentScope | null
  /** The conversation's attachments: the course file each was saved as. */
  attachments: readonly AgentAttachmentOut[]
  canEdit: boolean
  /** Messages follow it: sending the edit replaces them, which the editor says. */
  replacesLater: boolean
  /** Resolves false when the edit could not be sent; the editor stays open. */
  onEdit: MessageActions['edit']
}) {
  // What the editor starts with while editing; the editor reports `draft` as it changes.
  const [opened, setOpened] = useState<JSONContent | null>(null)
  const [draft, setDraft] = useState<PromptValue | null>(null)
  const editing = opened !== null
  const editor = useRef<PromptEditorHandle>(null)
  // A routine's run is told in the Program's time, as on the routines page.
  const timezone = useProgramTimezone(item.routine || item.previous ? programId : undefined)
  const savable = (value: PromptValue | null): value is PromptValue =>
    value !== null &&
    (value.text.trim() !== item.text.trim() ||
      !sameReferences(value.references, item.references)) &&
    (value.text.trim() !== '' || item.attachments.length > 0)
  const canSave = savable(draft)

  function open() {
    setDraft(null)
    setOpened(promptDoc(item.text, item.references))
  }

  async function save() {
    // Read from the editor: Enter right after a keystroke can come before `draft` re-renders.
    const sent = editor.current?.read() ?? draft
    if (opened === null || !savable(sent)) return
    const reopen = promptDoc(sent.text, sent.references)
    // Closes at once: the transcript already shows the edit while the answer streams.
    setOpened(null)
    if (!(await onEdit(item.id, sent.text, sent.references))) {
      setDraft(sent)
      setOpened(reopen)
    }
  }

  const actions = (
    <div className={cn('flex shrink-0 gap-0.5', hoverActions)}>
      {item.text ? <CopyAction text={item.text} /> : null}
      <Button
        variant="ghost"
        size="icon-sm"
        className={MESSAGE_ACTION}
        aria-label={m.assistant_edit()}
        disabled={!canEdit}
        onClick={open}
      >
        <Pencil />
      </Button>
    </div>
  )

  return (
    <Message align="end">
      <MessageContent>
        {item.routine && programId ? (
          <Link
            to="/p/$programId/assistant/routines/$routineId"
            params={{ programId, routineId: item.routine.id }}
            className="flex items-center justify-end gap-1 self-end rounded-md text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/30"
          >
            {item.trigger ? (
              <Zap aria-hidden className="size-3.5" />
            ) : (
              <CalendarClock aria-hidden className="size-3.5" />
            )}
            {item.trigger
              ? m.routines_run_header_event({
                  title: item.routine.title,
                  trigger: triggerCount(item.trigger),
                })
              : m.routines_run_header({
                  title: item.routine.title,
                  when: wallTime(item.routine.scheduledFor, timezone),
                })}
          </Link>
        ) : null}
        {item.attachments.length > 0 ? (
          <AttachmentGroup className="justify-end">
            {item.attachments.map((att) => (
              <Attachment key={att.id} size="xs">
                <AttachmentMedia>
                  {att.kind === 'image' ? <ImageIcon /> : <FileText />}
                </AttachmentMedia>
                <AttachmentContent>
                  <AttachmentTitle>{att.name}</AttachmentTitle>
                </AttachmentContent>
                <AttachmentSaveMenu
                  attachmentId={att.id}
                  name={att.name}
                  scope={scope}
                  fileItemId={attachments.find((a) => a.id === att.id)?.file_item_id ?? null}
                />
              </Attachment>
            ))}
          </AttachmentGroup>
        ) : null}
        {editing ? (
          <>
            <InputGroup className="relative w-full rounded-2xl">
              <PromptEditor
                ref={editor}
                label={m.assistant_edit_label()}
                programId={programId}
                initialContent={opened}
                focusOnMount
                menuSide="bottom"
                slash
                className="w-full"
                onChange={(value) => setDraft(value)}
                onEnter={() => void save()}
                onEscape={() => setOpened(null)}
              />
              <InputGroupAddon align="block-end" className="gap-1.5">
                {replacesLater ? (
                  <span className="mr-auto pl-1 text-xs text-muted-foreground">
                    {m.assistant_edit_replaces()}
                  </span>
                ) : null}
                <InputGroupButton
                  variant="ghost"
                  size="sm"
                  className="ml-auto"
                  onClick={() => setOpened(null)}
                >
                  {m.common_cancel()}
                </InputGroupButton>
                <InputGroupButton
                  variant="default"
                  size="sm"
                  disabled={!canSave || !canEdit}
                  onClick={() => void save()}
                >
                  {m.assistant_send()}
                </InputGroupButton>
              </InputGroupAddon>
            </InputGroup>
          </>
        ) : item.text ? (
          // The actions sit beside the bubble's last line, so showing them on hover takes no room.
          <div className="flex items-end justify-end gap-1">
            {actions}
            <Bubble align="end" variant="muted">
              <BubbleContent className="leading-6 whitespace-pre-wrap">
                {segments(item.text, item.references).map((part, i) =>
                  typeof part === 'string' ? (
                    part
                  ) : part.kind === 'file' ? (
                    <FileRefChip key={i} chip={part} />
                  ) : (
                    <RefChip key={i} chip={part} />
                  ),
                )}
                {item.trigger?.length ? (
                  <TriggerChips items={item.trigger} className="mt-2" />
                ) : null}
              </BubbleContent>
            </Bubble>
          </div>
        ) : editing ? null : (
          actions
        )}
        {item.previous && programId && !editing ? (
          <Link
            to="/p/$programId/assistant/{-$sessionId}"
            params={{ programId, sessionId: item.previous.sessionId }}
            className="self-end rounded-md bg-foreground/7 px-1.5 py-0.5 text-[0.8125rem] font-medium outline-none hover:bg-foreground/12 focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            {m.routines_previous({ when: wallDay(item.previous.scheduledFor, timezone) })}
          </Link>
        ) : null}
      </MessageContent>
    </Message>
  )
})

const sameReferences = (a: readonly MessageReference[], b: readonly MessageReference[]) =>
  a.length === b.length && a.every((r, i) => r.kind === b[i]?.kind && r.id === b[i]?.id)

/** One of Sem's answers; `memo`, like `UserMessage`. */
const AssistantMessage = memo(function AssistantMessage({
  item,
  citations,
  active,
  showReasoning,
  latest,
  regenerable,
  retryable,
  paused,
  actions,
}: {
  item: Extract<ViewItem, { kind: 'assistant' }>
  citations: ReturnType<typeof citationsOf>
  /** This answer is being written now. */
  active: boolean
  showReasoning: boolean
  /** The latest answer shows its actions without hovering. */
  latest: boolean
  /** It can be answered again in its place. */
  regenerable: boolean
  /** An error cut it short and it can be answered again: offered where it says so. */
  retryable: boolean
  /** It paused after a loop and can go on. */
  paused: boolean
  actions: MessageActions
}) {
  const onRetry = retryable ? () => actions.retry(item.id) : null
  return (
    <Message>
      <MessageContent className="gap-3">
        <Thinking item={item} active={active} showReasoning={showReasoning} />
        {item.asked.map((asked) => (
          <AskedBlock key={asked.key} asked={asked} citations={citations} />
        ))}
        {item.answer ? (
          <Markdown text={item.answer} citations={citations} streaming={active} />
        ) : null}
        <Receipts steps={item.steps} />
        <Remembered steps={item.steps} />
        {item.interrupted && !active ? (
          <InterruptedNote interrupted={item.interrupted} onRetry={onRetry} />
        ) : null}
        {item.answer || regenerable || paused ? (
          <MessageFooter className={cn('-mt-1 gap-0.5 px-0', latest ? null : hoverActions)}>
            {/* Kept in the layout while the answer streams, so nothing jumps. */}
            <div className={cn('flex gap-0.5', active && 'invisible')}>
              {item.answer ? <CopyAction text={item.answer} /> : null}
              {regenerable && !retryable ? (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className={MESSAGE_ACTION}
                  aria-label={m.assistant_regenerate()}
                  onClick={() => actions.regenerate(item.id)}
                >
                  <RotateCcw />
                </Button>
              ) : null}
              {paused ? <PausedNotice onContinue={actions.resume} /> : null}
            </div>
          </MessageFooter>
        ) : null}
      </MessageContent>
    </Message>
  )
})

/**
 * What can be done to a message, by its id. One set serves every row, so a row whose own props
 * did not change skips rendering while another answer streams (`UserMessage`).
 */
type MessageActions = {
  /** Resolves false when the edit could not be sent. */
  edit: (id: string, text: string, references: MessageReference[]) => Promise<boolean>
  regenerate: (id: string) => void
  retry: (id: string) => void
  resume: () => void
}

/**
 * At the end of an answer that was cut short, so it does not read as complete: stopped by the
 * user, or the error that ended it, with a way to answer again.
 */
function InterruptedNote({
  interrupted,
  onRetry,
}: {
  interrupted: Interrupted
  onRetry: (() => void) | null
}) {
  if (interrupted.by === 'stop') {
    return (
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <CircleStop aria-hidden className="size-3.5" />
        {m.assistant_stopped()}
      </p>
    )
  }
  return (
    <ErrorNote error={interrupted} action={onRetry ? <RetryButton onClick={onRetry} /> : null} />
  )
}

function RetryButton({ onClick }: { onClick: () => void }) {
  return (
    <Button variant="outline" size="xs" onClick={onClick}>
      <RotateCcw data-icon="inline-start" />
      {m.common_retry()}
    </Button>
  )
}

/** Why something failed, in the conversation where it happened. */
function ErrorNote({ error, action }: { error: ChatError; action: React.ReactNode }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className="flex items-center gap-1.5 text-xs text-destructive">
        <CircleAlert aria-hidden className="size-3.5 shrink-0" />
        {errorMessage({ error })}
      </span>
      {action}
    </div>
  )
}

/** Under an answer that paused because Sem kept repeating a step: why, and a button to go on. */
function PausedNotice({ onContinue }: { onContinue: () => void }) {
  return (
    <div className="ml-1 flex items-center gap-2">
      <span className="text-xs text-muted-foreground">{m.assistant_paused_loop()}</span>
      <Button variant="outline" size="xs" onClick={onContinue}>
        <Play data-icon="inline-start" />
        {m.assistant_continue()}
      </Button>
    </div>
  )
}

function AiSetupNeeded() {
  const settings = useSettingsDialog()
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <MessageCircle aria-hidden />
        </EmptyMedia>
        <EmptyTitle>{m.assistant_ai_missing_title()}</EmptyTitle>
        <EmptyDescription>{m.assistant_ai_missing_description()}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button
          onClick={() =>
            settings.open({ level: 'account', group: 'ai-models', section: 'ai-providers' })
          }
        >
          {m.assistant_ai_missing_action()}
        </Button>
      </EmptyContent>
    </Empty>
  )
}

/** The account setting `assistant.show_reasoning` (on unless turned off). */
function useShowReasoning(): boolean {
  const values = useQuery({
    ...settingsValueGetOptions({ path: { namespace: 'assistant' } }),
    staleTime: 60_000,
  }).data?.values as { show_reasoning?: boolean } | undefined
  return values?.show_reasoning ?? true
}

/**
 * Follows the newest message after the user sends one, even when they had scrolled up; while
 * the answer streams the scroller keeps to the bottom until the user scrolls away.
 */
function ScrollToEndOnSend({ sent }: { sent: number }) {
  const scroller = useMessageScroller()
  // Only a new message scrolls; the scroller's functions are not stable.
  const toEnd = useEffectEvent(() => scroller.scrollToEnd())
  useEffect(() => {
    if (sent > 0) toEnd()
  }, [sent])
  return null
}

/**
 * While earlier messages are not rendered: renders the ones before the first one shown, a batch
 * at a time. The next batch comes in the next idle moment, so the whole conversation ends up on
 * the page (find in page needs that) whatever the scroll position; once the first one shown
 * comes within a screen of the top it comes at once. The scroller keeps the view where it was as they are added
 * above. Remounted (`key`) after each, so it looks again whether the top is still near.
 *
 * Rendered with the messages, inside their `Suspense`: it watches only once they are on the page.
 * A watcher beside them would see the top near while the short loading state shows (the renderer
 * still loading) and render every message before the first one is shown.
 */
function EarlierMessages({
  viewport,
  onReach,
}: {
  viewport: RefObject<HTMLDivElement | null>
  onReach: () => void
}) {
  const reach = useEffectEvent(onReach)
  useEffect(() => {
    const root = viewport.current
    // The first message shown (`MessageScrollerItem`).
    const first = root?.querySelector('[data-message-id]')
    if (!root || !first) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) reach()
      },
      { root, rootMargin: '100% 0px 0px 0px' },
    )
    observer.observe(first)
    const cancelIdle = whenIdleToRender(() => startTransition(reach))
    return () => {
      observer.disconnect()
      cancelIdle()
    }
  }, [viewport])
  return null
}

/** The line shown between sending and the first word of the answer. */
function ThinkingPlaceholder() {
  return (
    <Trace aria-live="polite">
      <TraceLine status="running">
        <TraceIcon>
          <Brain />
        </TraceIcon>
        <TraceTitle>{m.assistant_thinking()}</TraceTitle>
      </TraceLine>
    </Trace>
  )
}

/** Where compacting is happening: below what is being compacted (dimmed above it). */
function CompactingDivider() {
  return (
    <div aria-live="polite" className="flex items-center gap-3 text-xs text-muted-foreground">
      <Separator className="flex-1" />
      <span className="flex items-center gap-1.5">
        <Spinner className="size-3.5" />
        <span className="shimmer motion-reduce:shimmer-none">{m.assistant_compacting()}</span>
      </span>
      <Separator className="flex-1" />
    </div>
  )
}

/** Where earlier turns were compacted; opened, the summary Sem works from (M12 §3.4). */
function CompactedDivider({ summary }: { summary: string }) {
  return (
    <Collapsible className="flex flex-col gap-2">
      <div className="flex items-center gap-3">
        <Separator className="flex-1" />
        <CollapsibleTrigger
          render={
            <Button
              variant="ghost"
              size="xs"
              className="group/trigger text-muted-foreground data-[panel-open]:text-foreground"
            />
          }
        >
          <Minimize2 aria-hidden />
          {m.assistant_compacted()}
          <ChevronDown
            aria-hidden
            className="transition-transform group-data-[panel-open]/trigger:rotate-180"
          />
        </CollapsibleTrigger>
        <Separator className="flex-1" />
      </div>
      <CollapsibleContent className="rounded-2xl bg-muted/60 px-4 py-3 text-sm">
        <p className="whitespace-pre-wrap">{summary}</p>
      </CollapsibleContent>
    </Collapsible>
  )
}

/**
 * One conversation with the assistant: the transcript, confirmation cards and the input.
 * Shared by the side panel and the full page. `sessionId` null is a new conversation, created
 * when the first message (or file) is sent.
 */
function ConversationSkeleton() {
  return (
    <div className="space-y-3">
      <Skeleton className="ml-auto h-9 w-2/3 rounded-3xl" />
      <Skeleton className="h-16 w-full rounded-2xl" />
    </div>
  )
}

export function Conversation({
  sessionId,
  pageScope,
  onCreated,
  question,
  onQuestionTaken,
  focusInput,
  draftKey: newDraftKey,
  initialDoc,
  starters,
  emptyDescription,
  className,
  contentClassName,
}: {
  sessionId: string | null
  pageScope: AgentScope | null
  onCreated: (id: string) => void
  /**
   * Where a new conversation's draft is kept, when not the Program's (`newConversationKey`):
   * one asked about a file is that file's.
   */
  draftKey?: string
  /** What the input of a new conversation starts with when nothing was typed in it yet. */
  initialDoc?: JSONContent
  /** Starting points in place of the suggestions from what is due (`SuggestionChips`). */
  starters?: readonly PromptStarter[]
  /** What an empty conversation says Sem is for, when not everything (one about a file). */
  emptyDescription?: string
  /** Sent once as soon as the conversation shows (the palette's "Ask AI"). */
  question?: { text: string; key: number; references?: MessageReference[] } | null
  onQuestionTaken?: () => void
  /** Puts the caret in the input when the conversation shows. */
  focusInput?: boolean
  className?: string
  /** Applied to the message column and the input area, so the scrollbar can sit at the edge. */
  contentClassName?: string
}) {
  const queryClient = useQueryClient()
  const ai = useAiStatus('chat')
  // What was prepared here before (another page, a closed panel, the other view): drafts belong
  // to the conversation, not to this component. A new one is the Program's it opened in.
  const [newKey] = useState(() => newDraftKey ?? newConversationKey(pageScope?.program_id))
  // Where its draft is: under the id as soon as the conversation is created.
  const home = useRef(sessionId ?? newKey)
  const chat = useChat(sessionId, (id) => {
    conversationDrafts.created(newKey, id)
    home.current = id
    onCreated(id)
  })
  // Its actions are called by name, not as methods of `chat`, which is new on every render: a
  // callback that called `chat.send` would be new on every render too, and so would the rows and
  // the input it is given to (the compiler keeps a callback only while what it uses is the same).
  const { send, edit, regenerate, retry, resume, decide, ensureSession, stop, itemKey } = chat
  const compactTurns = chat.compact
  const draftKey = sessionId ?? newKey
  const [draft, setDraft] = useState(() => conversationDrafts.get(draftKey))
  const showReasoning = useShowReasoning()
  // Counts the messages sent from here, so the transcript can follow each one.
  const [sent, setSent] = useState(0)
  const [decided, setDecided] = useState<ReadonlySet<string>>(() => new Set())
  // A new conversation works where the page is: the current term, or the term of the course.
  const newScope = pageScope
  const [newModel, setNewModel] = useState<AgentModelChoice | null>(draft.model ?? null)
  const [temporaryChoice, setTemporaryChoice] = useState(draft.temporary ?? false)
  const composer = useRef<ComposerHandle>(null)
  const [attachments, setAttachments] = useState<readonly PendingAttachment[]>(
    draft.attachments ?? [],
  )
  // Uploaded files stay with the conversation until sent or removed.
  useEffect(() => {
    conversationDrafts.update(draftKey, {
      attachments: attachments.filter((a) => a.id !== null && a.error === null),
    })
  }, [draftKey, attachments])
  /** Nothing was written beyond what the input started with (the file, beside a preview). */
  const untouched = (written: PromptValue) =>
    samePrompt(written, EMPTY_PROMPT) ||
    (initialDoc !== undefined && samePrompt(written, readPrompt(initialDoc)))
  const takeBack = useEffectEvent(({ doc, attachments: unsent }: Unsent) => {
    if (doc) {
      const written = conversationDrafts.get(draftKey).doc
      const kept = written && !untouched(readPrompt(written)) ? joinDocs(doc, written) : { ...doc }
      // Kept in the draft too: the input may be left before its editor exists to report it.
      conversationDrafts.update(draftKey, { doc: kept })
      if (kept && composer.current) composer.current.put(kept)
      // Still loading, without an input: it starts with this.
      else setDraft((current) => ({ ...current, doc: kept }))
    }
    if (unsent) setAttachments((current) => [...unsent, ...current])
  })
  useEffect(() => conversationDrafts.show(draftKey, (unsent) => takeBack(unsent)), [draftKey])
  // Keys removed from the composer, so an upload that finishes later is deleted, not kept.
  const removed = useRef(new Set<string>())
  const detail = chat.detail
  const scope = sessionId ? (detail?.session.scope ?? null) : newScope
  const temporary = sessionId ? (detail?.session.temporary ?? false) : temporaryChoice
  const model = sessionId ? (detail?.session.model ?? null) : newModel
  const programId = scope?.program_id ?? pageScope?.program_id
  const { courses } = useProgramEntities(programId)
  // A new (not temporary) conversation greets on holidays (M02 §5.8).
  const holiday = useHoliday(programId ?? '')
  const greeting = holiday && !temporary ? holiday : null
  // Answers need the Markdown renderer. An open conversation loads it at once, alongside its
  // messages. Evaluating it is a long task, so a new conversation waits until the panel has
  // settled, or until the first message is sent (`useChat`).
  useEffect(
    () => (sessionId ? void preloadMarkdown() : whenSettled(() => void preloadMarkdown())),
    [sessionId],
  )
  // This month's AI usage is at the user's limit (M06 §7.1): said above the input, which waits.
  const limited = ai.block === 'usage_limit' || chat.error?.code === USAGE_LIMIT_CODE
  const canSend = ai.available && !limited
  const items = detail ? buildItems(detail, chat.generating) : []
  // A routine run's conversation is unread until it is shown here.
  const { mutate: markSeen } = useMutation(agentSessionMarkSeenMutation())
  const unseen = detail?.session.routine?.unread ? detail.session.id : null
  useEffect(() => {
    if (unseen) markSeen({ path: { id: unseen } })
  }, [unseen, markSeen])
  const citations = detail ? citationsOf(detail) : NO_CITATIONS
  const attachmentsSent = detail?.attachments ?? NO_ATTACHMENTS
  // A long conversation opens with its latest items; earlier ones follow in idle batches, sooner
  // when the user scrolls up to them (`EarlierMessages`), so opening it is not one long render of every message. Counted
  // from the start, so answers added below do not push the first shown ones out.
  const [earlier, setEarlier] = useState<{ of: string; hidden: number } | null>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const loadedId = detail?.session.id ?? null
  const hidden = Math.min(
    earlier !== null && earlier.of === loadedId ? earlier.hidden : Number.MAX_SAFE_INTEGER,
    Math.max(0, items.length - FIRST_SHOWN),
  )
  if (loadedId !== null && earlier?.of !== loadedId) setEarlier({ of: loadedId, hidden })
  const hasWaiting = (detail?.calls ?? []).some((c) => c.card && c.status === 'pending')
  // Not while cards wait for an answer: they belong to the answer it would replace.
  const regenerateId =
    detail && !chat.generating && !hasWaiting ? (detail.regenerable ?? null) : null
  const paused = detail && !chat.generating ? pausedReason(detail) : null
  const canCompact = detail?.compactable ?? false

  // One set for every message (see `UserMessage`).
  const actions: MessageActions = {
    edit: (id, text, references) => {
      setSent((n) => n + 1)
      return edit(id, text, references)
    },
    regenerate: (id) => void regenerate(id),
    retry: (id) => {
      setSent((n) => n + 1)
      void retry(id, regenerateId === id)
    },
    resume: () => {
      setSent((n) => n + 1)
      void resume()
    },
  }

  async function compact(focus: string): Promise<boolean> {
    setSent((n) => n + 1)
    const result = await compactTurns(focus)
    if (result === 'skipped') toast(m.assistant_compact_nothing())
    return result !== 'failed'
  }

  const questionKey = question?.key
  useEffect(() => {
    if (!question || !canSend) return
    onQuestionTaken?.()
    const { text, references } = question
    void send({ text, references, scope: newScope, temporary, model }).then((ok) => {
      if (ok) return
      // Its references are written into it again, so sending it from the input keeps them.
      const mentions = (references ?? []).map((r) => `@${r.label} `).join('')
      conversationDrafts.giveBack(home.current, { doc: promptDoc(mentions + text, references) })
    })
    // Only a new question is sent; the rest of the state is read as it is now.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [questionKey, canSend])

  async function changeModel(next: AgentModelChoice | null) {
    if (!sessionId) {
      setNewModel(next)
      conversationDrafts.update(newKey, { model: next })
      return
    }
    try {
      const { data } = await agentSessionUpdate({
        path: { id: sessionId },
        body: { model: next },
        throwOnError: true,
      })
      queryClient.setQueryData<AgentSessionDetail>(
        agentSessionGetQueryKey({ path: { id: sessionId } }),
        (current) => (current ? { ...current, session: data } : current),
      )
    } catch (err) {
      toastError(err)
    }
  }

  async function addFiles(files: File[]) {
    const room = MAX_ATTACHMENTS - attachments.length
    const accepted = files.slice(0, Math.max(0, room))
    if (accepted.length < files.length) {
      toast.error(m.assistant_attach_limit({ count: MAX_ATTACHMENTS }))
    }
    if (accepted.length === 0) return
    const pending = accepted.map((file) => ({
      key: `${file.name}-${file.size}-${Math.random()}`,
      name: file.name,
      kind: file.type.startsWith('image/') ? ('image' as const) : ('file' as const),
      id: null,
      preview: file.type.startsWith('image/') ? URL.createObjectURL(file) : null,
      error: file.size > MAX_ATTACHMENT_BYTES ? m.error_agent_attachment_too_large() : null,
    }))
    setAttachments((current) => [...current, ...pending])
    let id: string
    try {
      id = await ensureSession(newScope, temporary, model)
    } catch (err) {
      const message = errorMessage(err)
      setAttachments((current) =>
        current.map((a) => (pending.some((p) => p.key === a.key) ? { ...a, error: message } : a)),
      )
      return
    }
    await Promise.all(
      accepted.map(async (file, index) => {
        const entry = pending[index]
        if (!entry || entry.error) return
        try {
          const { data } = await agentAttachmentUpload({
            body: { session_id: id, file },
            throwOnError: true,
          })
          if (removed.current.has(entry.key)) {
            // Removed while it was uploading: nothing will send it.
            void agentAttachmentDelete({ path: { id: data.id } })
            return
          }
          queryClient.setQueryData<AgentSessionDetail>(
            agentSessionGetQueryKey({ path: { id } }),
            (current) =>
              current
                ? { ...current, attachments: [...current.attachments, data as AgentAttachmentOut] }
                : current,
          )
          setAttachments((current) =>
            current.map((a) => (a.key === entry.key ? { ...a, id: data.id } : a)),
          )
        } catch (err) {
          const message = errorMessage(err)
          setAttachments((current) =>
            current.map((a) => (a.key === entry.key ? { ...a, error: message } : a)),
          )
        }
      }),
    )
  }

  function removeAttachment(key: string) {
    const gone = attachments.find((a) => a.key === key)
    if (gone?.preview) URL.revokeObjectURL(gone.preview)
    setAttachments((current) => current.filter((a) => a.key !== key))
    removed.current.add(key)
    const id = gone?.id
    const session = detail?.session.id
    if (!id || !session) return
    // Unsent uploads count against storage until they are deleted (M12 §4).
    void agentAttachmentDelete({ path: { id } })
    queryClient.setQueryData<AgentSessionDetail>(
      agentSessionGetQueryKey({ path: { id: session } }),
      (current) =>
        current
          ? { ...current, attachments: current.attachments.filter((a) => a.id !== id) }
          : current,
    )
  }

  async function submit(input: ComposerSubmit): Promise<boolean> {
    const taken = attachments
    const ready = taken.filter((a) => a.id !== null)
    setSent((n) => n + 1)
    // With the text: what is attached from now on is for the next message.
    setAttachments([])
    const ok = await send({
      text: input.text,
      references: input.references,
      attachmentIds: ready.map((a) => a.id as string),
      scope: newScope,
      temporary,
      model,
    })
    if (ok) for (const a of taken) if (a.preview) URL.revokeObjectURL(a.preview)
    if (!ok && ready.length > 0) conversationDrafts.giveBack(home.current, { attachments: ready })
    return ok
  }

  // Files dropped anywhere on the conversation become attachments. Drops elsewhere are left
  // alone, so the page beside the panel (e.g. course files) still takes its own.
  const dropzone = useDropzone({
    noClick: true,
    noKeyboard: true,
    preventDropOnDocument: false,
    onDrop: (files) => {
      if (files.length > 0) void addFiles(files)
    },
  })

  // Until it is known whether AI is set up (and, without it, whether this conversation has
  // messages to show), show neither the chat nor the setup prompt, so one never flashes before
  // the other. The status is usually cached already (prefetched by the signed-in layout).
  if (ai.pending || (!ai.available && chat.loading)) {
    return <div className={cn('flex min-h-0 flex-1 flex-col', className)} />
  }
  if (!ai.available && items.length === 0) {
    return (
      <div className={cn('flex min-h-0 flex-1 flex-col justify-center p-4', className)}>
        <AiSetupNeeded />
      </div>
    )
  }

  const lastAssistant = items.findLast((item) => item.kind === 'assistant')
  // An error cut the last answer short: answering again is offered where it says so.
  const retryLast =
    lastAssistant?.kind === 'assistant' &&
    lastAssistant.interrupted?.by === 'error' &&
    items.at(-1) === lastAssistant &&
    !chat.generating
  // What Sem waits on takes the input's place until it is answered; a card leaves as soon as it
  // is decided, and comes back if sending the decision fails.
  const waiting = (detail?.calls ?? [])
    .filter((c) => c.card && c.status === 'pending' && !decided.has(c.id))
    .toSorted((a, b) => a.created_at.localeCompare(b.created_at))
  // What is being compacted now is dimmed, with a running divider below it.
  const compacted =
    detail && chat.compacting
      ? compactingItems(detail, items, chat.compactingUntil)
      : new Set<string>()
  // Before the first message the input waits in the middle, with the suggestions under it.
  const fresh = !chat.loading && items.length === 0
  const lastCompacted = items.findLast((item) => compacted.has(item.id))?.id

  return (
    <section
      aria-label={m.assistant_conversation_label()}
      {...dropzone.getRootProps({
        role: 'region',
        className: cn('relative flex min-h-0 min-w-0 flex-1 flex-col outline-none', className),
      })}
    >
      {dropzone.isDragActive ? (
        <FileDropOverlay label={m.assistant_drop_files()} className="inset-2 z-30 rounded-2xl" />
      ) : null}
      {sessionId ? null : (
        // Top right, like the incognito switch of other assistants; only before the first message.
        <Tooltip>
          <TooltipTrigger
            render={
              <Toggle
                size="sm"
                aria-label={m.assistant_temporary_chat()}
                pressed={temporary}
                onPressedChange={(pressed) => {
                  setTemporaryChoice(pressed)
                  conversationDrafts.update(newKey, { temporary: pressed })
                }}
                className="absolute top-2 right-3 z-20 px-2"
              />
            }
          >
            <MessageCircleDashed aria-hidden />
          </TooltipTrigger>
          <TooltipContent>
            {temporary ? m.assistant_temporary_chat_off() : m.assistant_temporary_chat_on()}
          </TooltipContent>
        </Tooltip>
      )}
      <MessageScrollerProvider autoScroll defaultScrollPosition="end">
        <ScrollToEndOnSend sent={sent} />
        <MessageScroller className="min-h-0 flex-1">
          <MessageScrollerViewport ref={viewport} aria-label={m.assistant_messages_label()}>
            <MessageScrollerContent
              className={cn('gap-6 px-4 py-4', contentClassName)}
              // Screen readers announce what is added to the log (`role="log"`, polite): not the
              // earlier messages filled in above. Changes while it is off are not announced, then
              // or later (`aria-busy` would only hold them back). An answer that streams while
              // they are filled in (a few idle moments after opening) is read from then on.
              aria-live={hidden > 0 ? 'off' : undefined}
            >
              {/* At the top, once the earliest messages are shown: the first element stays a message
                  while earlier ones are added above it, which keeps the view where it was. */}
              {sessionId && temporary && !chat.loading && hidden === 0 ? (
                <p className="flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
                  <MessageCircleDashed aria-hidden className="size-3.5" />
                  {m.assistant_temporary_chat()} · {m.assistant_temporary_chat_hint()}
                </p>
              ) : null}
              {chat.loading ? (
                <ConversationSkeleton />
              ) : items.length === 0 ? (
                // Right above the input, which sits in the middle until the first message.
                <Empty className="mt-auto flex-none border-0 pb-2">
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      {temporary ? (
                        <MessageCircleDashed aria-hidden />
                      ) : (
                        <MessageSquareText aria-hidden />
                      )}
                    </EmptyMedia>
                    <EmptyTitle>
                      {greeting ? (
                        <HolidayGreeting id={greeting.id} />
                      ) : temporary ? (
                        m.assistant_temporary_empty_title()
                      ) : (
                        m.assistant_empty_title()
                      )}
                    </EmptyTitle>
                    <EmptyDescription>
                      {temporary
                        ? m.assistant_temporary_empty_description()
                        : (emptyDescription ?? m.assistant_empty_description())}
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : (
                // Answers wait for their renderer together (see `Markdown`).
                <Suspense fallback={<ConversationSkeleton />}>
                  {hidden > 0 ? (
                    <EarlierMessages
                      key={hidden}
                      viewport={viewport}
                      onReach={() =>
                        loadedId !== null &&
                        setEarlier({ of: loadedId, hidden: Math.max(0, hidden - FIRST_SHOWN) })
                      }
                    />
                  ) : null}
                  <ChipCourses value={courses}>
                    {items.slice(hidden).flatMap((item) => [
                      <MessageScrollerItem
                        // A sent message keeps its key when the server names it.
                        key={itemKey(item.id)}
                        messageId={item.id}
                        className={cn(
                          'transition-opacity duration-300',
                          compacted.has(item.id) && 'opacity-40',
                        )}
                      >
                        {item.kind === 'compacted' ? (
                          <CompactedDivider summary={item.summary} />
                        ) : item.kind === 'user' ? (
                          <UserMessage
                            item={item}
                            programId={programId}
                            scope={scope}
                            attachments={attachmentsSent}
                            canEdit={!chat.generating && !item.id.startsWith('pending-')}
                            replacesLater={item !== items.at(-1)}
                            onEdit={actions.edit}
                          />
                        ) : (
                          <AssistantMessage
                            item={item}
                            citations={citations}
                            active={item === lastAssistant && chat.generating}
                            showReasoning={showReasoning}
                            latest={item === lastAssistant}
                            regenerable={regenerateId === item.id}
                            retryable={retryLast && item === lastAssistant}
                            paused={paused !== null && item === lastAssistant}
                            actions={actions}
                          />
                        )}
                      </MessageScrollerItem>,
                      // Below what is being compacted; one flat list keeps the keys on one level.
                      ...(item.id === lastCompacted
                        ? [
                            <MessageScrollerItem key="compacting" messageId="compacting">
                              <CompactingDivider />
                            </MessageScrollerItem>,
                          ]
                        : []),
                    ])}
                  </ChipCourses>
                </Suspense>
              )}
              {chat.generating && items.at(-1)?.kind === 'user' ? <ThinkingPlaceholder /> : null}
              {chat.error && !limited ? (
                // What failed before or around a turn (the answer itself says why it stopped).
                <ErrorNote
                  error={chat.error}
                  action={
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={m.common_close()}
                      onClick={chat.clearError}
                    >
                      <X />
                    </Button>
                  }
                />
              ) : null}
            </MessageScrollerContent>
          </MessageScrollerViewport>
          <MessageScrollerButton />
        </MessageScroller>
      </MessageScrollerProvider>
      <div
        // At the bottom, where the page keeps the uploads panel above it (`AssistantPage`).
        data-slot={fresh ? undefined : 'conversation-input'}
        className={cn(
          // Grows to hold the input in the middle; after the first message it eases to the bottom.
          'w-full shrink-0 space-y-2 px-3 pb-3 transition-[flex-grow] duration-500 ease-out motion-reduce:transition-none',
          fresh ? 'grow' : 'grow-0',
          contentClassName,
        )}
      >
        {limited ? (
          // Raised there, the next message goes through: the refusal is not kept.
          <UsageLimitNotice onFix={chat.clearError} />
        ) : null}
        {/* The input and the waiting panel share one spot; the area eases to the new height. */}
        <SmoothHeight animateKey={waiting.length > 0 ? 'pending' : 'input'}>
          <Swap itemKey={waiting.length > 0 ? 'pending' : null}>
            <PendingDock
              proposals={waiting}
              disabled={chat.generating}
              onDecide={(decisions) => {
                const ids = decisions.map((d) => d.proposalId)
                setDecided((current) => new Set([...current, ...ids]))
                setSent((n) => n + 1)
                void decide(decisions).then((ok) => {
                  if (ok) return
                  setDecided((current) => new Set([...current].filter((id) => !ids.includes(id))))
                })
              }}
            />
          </Swap>
          {/* Hidden, not unmounted, while the panel is up: a draft typed meanwhile is kept. */}
          <Reveal shown={waiting.length === 0}>
            <Composer
              ref={composer}
              programId={programId}
              generating={chat.generating}
              disabled={!canSend}
              attachments={attachments}
              onFiles={(files) => void addFiles(files)}
              onRemoveAttachment={removeAttachment}
              onSubmit={submit}
              onUnsent={(doc) => conversationDrafts.giveBack(home.current, { doc })}
              onStop={() => void stop()}
              model={model}
              onModel={(next) => void changeModel(next)}
              focusInput={focusInput}
              initialContent={draft.doc ?? (sessionId ? null : (initialDoc ?? null))}
              onContentChange={(doc) => conversationDrafts.update(draftKey, { doc })}
              context={sessionId ? (detail?.context ?? null) : null}
              canCompact={canCompact}
              compacting={chat.compacting}
              onCompact={compact}
            />
          </Reveal>
        </SmoothHeight>
        {limited ? null : !chat.loading && items.length === 0 && starters ? (
          <PromptStarters
            starters={starters}
            disabled={chat.generating || !canSend}
            onPick={(prompt) => {
              // The input still holds only what it started with (the file): the starting point
              // asks about it already, so the input empties rather than repeating it.
              const written = composer.current?.read()
              if (written && untouched(written)) {
                composer.current?.clear()
              }
              setSent((n) => n + 1)
              void send({ ...prompt, scope: newScope, temporary, model })
            }}
          />
        ) : !chat.loading && items.length === 0 && scope ? (
          <SuggestionChips
            scope={scope}
            courses={courses}
            disabled={chat.generating || !canSend}
            onPick={(prompt) => {
              setSent((n) => n + 1)
              void send({ ...prompt, scope: newScope, temporary, model })
            }}
          />
        ) : null}
      </div>
    </section>
  )
}
