import type { AgentModelChoice, ContextUsage } from '@semestra/api-client'
import type { JSONContent } from '@tiptap/core'
import { ArrowUp, FileText, Plus, Square, X } from 'lucide-react'
import {
  type ReactNode,
  type Ref,
  useDeferredValue,
  useImperativeHandle,
  useRef,
  useState,
} from 'react'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import {
  Attachment,
  AttachmentAction,
  AttachmentActions,
  AttachmentContent,
  AttachmentGroup,
  AttachmentMedia,
  AttachmentTitle,
} from '@/ui/attachment'
import { InputGroup, InputGroupAddon, InputGroupButton } from '@/ui/input-group'
import { Spinner } from '@/ui/spinner'
import { EMPTY_PROMPT, type MessageReference, type PromptValue, readPrompt } from '../prompt'
import { ContextMeter } from './ContextMeter'
import { ModelPicker } from './ModelPicker'
import { IconSwap, INPUT_FRAME } from './motion'
import { PROMPT_CLASS, PromptEditor, type PromptEditorHandle } from './PromptEditor'

export type PendingAttachment = {
  key: string
  name: string
  kind: 'image' | 'file'
  /** Set once uploaded. */
  id: string | null
  preview: string | null
  error: string | null
}

/** What the conversation around the input can ask of it. */
export type ComposerHandle = {
  /** What is written now. */
  read: () => PromptValue
  /** Empties the input. */
  clear: () => void
  /** Puts back a message that could not be sent, unless something else was written since. */
  restore: (doc: JSONContent) => void
}

export type ComposerSubmit = {
  text: string
  /** Skills, courses, terms and files picked with `/` and `@`. */
  references: MessageReference[]
}

function IconButton({
  label,
  children,
  ...props
}: { label: string; children: ReactNode } & Omit<
  Parameters<typeof InputGroupButton>[0],
  'children'
>) {
  return (
    <InputGroupButton aria-label={label} {...props}>
      {children}
    </InputGroupButton>
  )
}

/** From this share of the context on, the input shows how full it is (and offers compacting). */
const CONTEXT_SHOWN_FROM = 0.7

/** Only the trigger of the `/` or `@` menu: nothing to send yet. */
const TRIGGER_ONLY = /^[/、@＠]$/

/**
 * Where the user writes (M12 §6.1): Enter sends and Shift+Enter breaks the line, `/` picks
 * skills, `@` refers to a course, term or course file, all as chips in the text; files can be
 * attached, pasted or dropped, the model can be picked, and a running answer can be stopped.
 */
export function Composer({
  ref,
  programId,
  generating,
  disabled,
  attachments,
  onFiles,
  onRemoveAttachment,
  onSubmit,
  onStop,
  model,
  onModel,
  focusInput,
  initialContent = null,
  onContentChange,
  context,
  canCompact = false,
  compacting: compactingNow = false,
  onCompact,
}: {
  ref?: Ref<ComposerHandle>
  programId: string | undefined
  generating: boolean
  disabled: boolean
  attachments: readonly PendingAttachment[]
  onFiles: (files: File[]) => void
  onRemoveAttachment: (key: string) => void
  /** Resolves false when the message could not be sent; the text is kept. */
  onSubmit: (input: ComposerSubmit) => Promise<boolean>
  onStop: () => void
  /** The model picked for the conversation; null answers with the AI settings' choice. */
  model: AgentModelChoice | null
  onModel: (next: AgentModelChoice | null) => void
  focusInput?: boolean
  /** What the input starts with (a draft carried over from the other view). */
  initialContent?: JSONContent | null
  /** Reports what is being written. */
  onContentChange?: (doc: JSONContent) => void
  /** How full the conversation's context is, once a request measured it. */
  context?: ContextUsage | null
  /** There are turns before the last message to compact. */
  canCompact?: boolean
  /** Earlier turns are being compacted now (sending waits: `generating` is set too). */
  compacting?: boolean
  /** Compacts the conversation now (`/compact` or the context card's button), keeping `focus`. */
  onCompact?: (focus: string) => Promise<boolean>
}) {
  const [value, setValue] = useState<PromptValue>(() =>
    initialContent ? readPrompt(initialContent) : EMPTY_PROMPT,
  )
  const editor = useRef<PromptEditorHandle>(null)
  // What the editor starts with, should something be put back before it exists.
  const [startContent, setStartContent] = useState(initialContent)
  // What is written, to put back when sending fails.
  const editorDoc = useRef<JSONContent | null>(initialContent)
  const fileInput = useRef<HTMLInputElement>(null)
  const submitting = useRef(false)
  useImperativeHandle(ref, () => ({
    // Before the editor exists (it is created a render later), what it starts with.
    read: () => editor.current?.read() ?? value,
    clear: () => editor.current?.setContent(null),
    restore: (doc) => {
      const now = editor.current?.read() ?? value
      if (now.compact || now.text.trim()) return
      if (editor.current) return editor.current.setContent(doc)
      setStartContent(doc)
      setValue(readPrompt(doc))
      editorDoc.current = doc
      onContentChange?.(doc)
    },
  }))

  // Creating and focusing the editor (ProseMirror) is a long task: the conversation draws first,
  // with a stand-in of the same size, and the editor takes its place in the next render.
  const editorReady = useDeferredValue(true, false)

  const compacting = value.compact && Boolean(onCompact)
  const uploading = attachments.some((a) => a.id === null && a.error === null)
  const ready = attachments.filter((a) => a.id !== null)
  const canSend =
    !disabled &&
    !generating &&
    !uploading &&
    (compacting ||
      (value.text.trim() !== '' && !TRIGGER_ONLY.test(value.text.trim())) ||
      ready.length > 0)

  async function submit() {
    // `canSend` is from the last render: a second Enter before it re-renders would send twice.
    if (!canSend || submitting.current) return
    submitting.current = true
    const sent: ComposerSubmit = { text: value.text, references: value.references }
    const compact = compacting && onCompact
    const doc = editorDoc.current
    editor.current?.setContent(null)
    const ok = await (compact ? compact(value.text.trim()) : onSubmit(sent)).finally(() => {
      submitting.current = false
    })
    if (!ok) editor.current?.setContent(doc)
  }

  return (
    <div className="relative">
      <InputGroup className={INPUT_FRAME}>
        {attachments.length > 0 ? (
          <InputGroupAddon align="block-start" className="flex-wrap justify-start gap-1.5">
            <AttachmentGroup className="w-full">
              {attachments.map((att) => (
                <Attachment
                  key={att.key}
                  size="xs"
                  state={att.error ? 'error' : att.id ? 'done' : 'uploading'}
                >
                  <AttachmentMedia variant={att.preview ? 'image' : 'icon'}>
                    {att.id === null && att.error === null ? (
                      <Spinner />
                    ) : att.preview ? (
                      <img src={att.preview} alt="" />
                    ) : (
                      <FileText />
                    )}
                  </AttachmentMedia>
                  <AttachmentContent>
                    <AttachmentTitle>{att.error ?? att.name}</AttachmentTitle>
                  </AttachmentContent>
                  <AttachmentActions>
                    <AttachmentAction
                      aria-label={m.assistant_attachment_remove({ name: att.name })}
                      onClick={() => onRemoveAttachment(att.key)}
                    >
                      <X />
                    </AttachmentAction>
                  </AttachmentActions>
                </Attachment>
              ))}
            </AttachmentGroup>
          </InputGroupAddon>
        ) : null}
        {editorReady ? (
          <PromptEditor
            ref={editor}
            label={m.assistant_input_label()}
            placeholder={m.assistant_input_placeholder()}
            programId={programId}
            slash
            canCompact={Boolean(onCompact) && canCompact}
            disabled={disabled}
            focusOnMount={focusInput}
            initialContent={startContent}
            className="w-full"
            onChange={(next, doc) => {
              setValue(next)
              editorDoc.current = doc
              onContentChange?.(doc)
            }}
            onEnter={() => void submit()}
            onFiles={onFiles}
          />
        ) : (
          <div aria-hidden className="w-full">
            <div className={cn(PROMPT_CLASS, !value.text && 'text-muted-foreground')}>
              {value.text || m.assistant_input_placeholder()}
            </div>
          </div>
        )}
        <InputGroupAddon align="block-end" className="justify-between">
          <div className="flex min-w-0 items-center gap-1.5">
            <IconButton
              label={m.assistant_attach()}
              size="icon-sm"
              variant="outline"
              className="rounded-full"
              disabled={disabled}
              onClick={() => fileInput.current?.click()}
            >
              <Plus />
            </IconButton>
            <ModelPicker value={model} disabled={generating} onChange={onModel} />
            {context &&
            context.window > 0 &&
            onCompact &&
            context.used / context.window >= CONTEXT_SHOWN_FROM ? (
              <ContextMeter
                used={context.used}
                window={context.window}
                parts={context.parts ?? null}
                canCompact={canCompact && !generating && !disabled}
                compacting={compactingNow}
                onCompact={() => {
                  // Like `/compact`: what to keep is typed here, and sending compacts.
                  editor.current?.startCompact()
                }}
              />
            ) : null}
          </div>
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            accept="image/png,image/jpeg,image/webp,image/gif,application/pdf,text/*,.md,.csv,.json,.ics,.html,.docx,.pptx,.xlsx"
            onChange={(event) => {
              onFiles([...(event.target.files ?? [])])
              event.target.value = ''
            }}
          />
          {/* One button that turns into stop and back, so the change eases instead of jumping. */}
          <IconButton
            label={generating ? m.assistant_stop() : m.assistant_send()}
            size="icon-sm"
            variant={generating ? 'secondary' : 'default'}
            className="rounded-full transition-[background-color,color,opacity] duration-200"
            disabled={!generating && !canSend}
            onClick={generating ? onStop : () => void submit()}
          >
            <IconSwap itemKey={generating ? 'stop' : 'send'}>
              {generating ? <Square className="fill-current" /> : <ArrowUp />}
            </IconSwap>
          </IconButton>
        </InputGroupAddon>
      </InputGroup>
    </div>
  )
}
