import type { Course, TaskCreateInputBody } from '@semestra/api-client'
import { useEffect, useRef, useState } from 'react'
import { isComposing } from '@/lib/composing'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import { ClipboardPaste } from 'lucide-react'
import { Button } from '@/ui/button'
import { useQueryClient } from '@tanstack/react-query'
import { AiRequired } from '@/components/AiRequired'
import { toastError } from '@/lib/errors'
import { startPastedImport } from '@/modules/imports/starting-paste'
import { preloadPastedView } from './pasted/PastedImports'
import { importableText, type NewTaskPlace } from '../new-task'
import { editorRowProps, focusAt, useEditorExit } from './editor-exit'
import { useNewTaskDraft } from '../draft'
import { type UnsavedTask, unsavedTasks, useUnsavedTask } from '../unsaved'
import { TaskChips } from './TaskChips'
import { TitleInput } from './TitleInput'
import { NOTES_MAX, TITLE_MAX } from '../limits'

type Props = {
  programId: string
  /** Names the place of the row: a task that could not be saved opens the row here again. */
  draftKey: string
  /** Set while the row is open; a new value starts a fresh task. */
  openKey: number | null
  /** Opens the row from its empty circle; without it the row shows only while open. */
  onOpen?: () => void
  onClose: () => void
  place: NewTaskPlace
  courses: readonly Course[]
  /** The Program's today, for "Today"/"Tomorrow" labels. */
  today: string
  /** The Program's time zone, which dates typed in the title are read in. */
  timezone: string
  hideCourse?: boolean
  /** The `smart_parsing` setting: read dates, priority marks and course codes in the title. */
  smartParsing: boolean
  /** Smaller, for board cards. */
  compact?: boolean
  /** The board card it is in: pasted text read from here is reviewed in the card. */
  origin?: string
  /** Resolves with the new task, or `undefined` when it was not saved. */
  onAdd: (body: TaskCreateInputBody) => Promise<unknown>
}

/**
 * The new task at the end of a list (M05 §5.1), like Reminders: the empty circle opens it with
 * the title, the notes and the same chips as a task being edited (date, priority, course, flag).
 * Enter adds the task and leaves the row open for the next one; a click outside adds what was
 * typed and closes it; Esc drops it. Closed while a task typed in it could not be saved, it opens
 * again with that task.
 */
export function NewTaskRow({ openKey, onOpen, onClose, compact, ...editor }: Props) {
  const unsaved = useUnsavedTask(editor.draftKey)
  const circle = (
    <span
      aria-hidden
      className={cn(
        'shrink-0 rounded-full border border-dashed border-muted-foreground/50',
        compact ? 'size-4.5' : 'mt-0.5 size-5',
      )}
    />
  )
  if (openKey !== null || unsaved) {
    return (
      <NewTaskEditor
        key={openKey ?? `unsaved-${unsaved?.id}`}
        unsaved={openKey === null ? unsaved : null}
        circle={circle}
        compact={compact}
        onClose={() => {
          if (openKey === null && unsaved) unsavedTasks.remove(editor.draftKey, unsaved.id)
          onClose()
        }}
        {...editor}
      />
    )
  }
  if (!onOpen) return null
  return (
    // The same gap above as the open row, so opening it moves nothing.
    <li className="mt-1 flex items-center gap-3 rounded-2xl px-3 py-2.5">
      {circle}
      <button
        type="button"
        className="flex-1 cursor-text text-left text-base font-medium text-transparent outline-none hover:text-muted-foreground focus-visible:text-muted-foreground"
        onClick={onOpen}
      >
        {m.tasks_new_row()}
      </button>
    </li>
  )
}

function NewTaskEditor({
  programId,
  draftKey,
  unsaved,
  circle,
  onClose,
  place,
  courses,
  today,
  timezone,
  hideCourse,
  smartParsing,
  compact,
  onAdd,
  origin,
}: Omit<Props, 'openKey' | 'onOpen'> & { circle: React.ReactNode; unsaved: UnsavedTask | null }) {
  const rowRef = useRef<HTMLLIElement>(null)
  const titleRef = useRef<HTMLInputElement>(null)
  const closed = useRef(false)
  const queryClient = useQueryClient()
  // Pasted text that reads like more than a title, offered for import while the title is still
  // what the paste made it: `text` is that title with the line breaks the input dropped, `title`
  // the input's value right after the paste (null until its change arrives).
  const [pasted, setPasted] = useState<{ text: string; title: string | null } | null>(null)
  const draft = useNewTaskDraft({
    place,
    draftKey,
    unsaved,
    courses,
    timezone,
    readCourse: !hideCourse,
    enabled: smartParsing,
    onAdd,
  })
  // Opened again by a save that failed, it takes no focus from what the user does by then, and
  // a click elsewhere does not send it again until they have been in it.
  const entered = useRef(false)
  const reopened = unsaved !== null
  useEffect(() => {
    if (!reopened) focusAt(titleRef.current)
    // Text may be pasted into the row: the blocks that read it are ready by then.
    void preloadPastedView()
  }, [reopened])
  // Not blocked while an earlier add is saving, so tasks can be typed one after another.
  const add = () => {
    if (draft.add()) setPasted(null)
  }
  const finish = (save: boolean) => {
    if (closed.current) return
    closed.current = true
    if (save) add()
    onClose()
  }
  useEditorExit(rowRef, {
    onLeave: () => {
      if (entered.current || draft.blank) finish(true)
    },
    onEscape: () => finish(false),
  })
  const importPasted = (text: string) => {
    // The row turns into the reading in its place; nothing is added as a task.
    finish(false)
    startPastedImport(
      queryClient,
      programId,
      {
        courseId: draft.values.course_id,
        termId: place.termId,
        listId: place.listId,
        page: place.page,
      },
      text.trim(),
      origin,
    ).catch(toastError)
  }
  const offered = pasted !== null && pasted.title === draft.title ? pasted.text : null
  const keys = (event: React.KeyboardEvent, enterAdds: boolean) => {
    if (isComposing(event.nativeEvent)) return
    if (event.key === 'Enter' && (enterAdds || event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      add()
      focusAt(titleRef.current)
    }
  }
  return (
    <li
      ref={rowRef}
      onPointerDownCapture={(event) => {
        editorRowProps.onPointerDownCapture(event)
        entered.current = true
      }}
      onFocusCapture={(event) => {
        editorRowProps.onFocusCapture(event)
        entered.current = true
      }}
      className={cn(
        // A gap above, so its background does not run into a selected or hovered row's.
        'mt-1 flex items-start bg-muted/70',
        compact ? 'gap-2 rounded-lg px-2 py-1.5' : 'gap-3 rounded-2xl px-3 py-2.5',
      )}
    >
      {circle}
      <div className="min-w-0 flex-1 space-y-0.5">
        <TitleInput
          ref={titleRef}
          tokens={draft.tokens}
          onKeep={draft.keep}
          aria-label={m.tasks_new_row()}
          placeholder={m.tasks_new_row()}
          className={cn(
            'block w-full bg-transparent p-0 font-medium outline-none placeholder:text-muted-foreground',
            compact ? 'text-sm' : 'text-base',
          )}
          value={draft.title}
          maxLength={TITLE_MAX}
          onChange={(event) => {
            const title = event.target.value
            draft.setTitle(title)
            // The paste's own change fixes the title it made; any later edit withdraws the offer.
            if (pasted?.title === null) setPasted({ text: pasted.text, title })
            else if (pasted) setPasted(null)
          }}
          onKeyDown={(event) => keys(event, true)}
          onPaste={(event) => {
            const text = event.clipboardData.getData('text/plain')
            const { value, selectionStart, selectionEnd } = event.currentTarget
            const whole = `${value.slice(0, selectionStart ?? value.length)}${text}${value.slice(selectionEnd ?? value.length)}`
            const importable = importableText(text)
            setPasted(importable ? { text: whole, title: null } : null)
            // Lines pasted into one: shown from their start, so what was pasted reads at a glance.
            if (importable) {
              const input = event.currentTarget
              requestAnimationFrame(() => {
                input.scrollLeft = 0
              })
            }
          }}
        />
        <div
          className={cn(
            'grid transition-[grid-template-rows,opacity] duration-200 ease-out',
            offered ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0',
          )}
        >
          {/* Collapsed, nothing in it can be reached (the AI notice in its place included). */}
          <div className="min-h-0 overflow-hidden" inert={!offered} aria-hidden={!offered}>
            <AiRequired purpose="extraction">
              <Button
                variant="link"
                size="xs"
                className={cn('h-auto px-0 py-0.5', !compact && 'text-sm')}
                onClick={() => offered && importPasted(offered)}
              >
                <ClipboardPaste aria-hidden data-icon="inline-start" />
                {m.tasks_import_pasted()}
              </Button>
            </AiRequired>
          </div>
        </div>
        <textarea
          aria-label={m.tasks_notes_label()}
          placeholder={m.tasks_notes_label()}
          rows={Math.min(Math.max(draft.notes.split('\n').length, 1), 4)}
          maxLength={NOTES_MAX}
          className={cn(
            'block max-h-[4lh] field-sizing-content w-full resize-none overflow-hidden bg-transparent p-0 text-muted-foreground outline-none placeholder:text-muted-foreground/70',
            compact ? 'text-xs' : 'text-sm',
          )}
          value={draft.notes}
          onChange={(event) => draft.setNotes(event.target.value)}
          onKeyDown={(event) => keys(event, false)}
        />
        <div className="pt-1.5 pb-0.5">
          <TaskChips
            task={draft.values}
            fromTitle={draft.fromTitle}
            courses={courses}
            today={today}
            hideCourse={hideCourse}
            overdue={draft.values.due_date !== null && draft.values.due_date < today}
            onChange={draft.change}
          />
        </div>
      </div>
    </li>
  )
}
