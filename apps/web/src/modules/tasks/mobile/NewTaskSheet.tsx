import type { Course, TaskCreateInputBody } from '@semestra/api-client'
import { useState } from 'react'
import { isComposing } from '@/lib/composing'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle } from '@/ui/drawer'
import { Textarea } from '@/ui/textarea'
import { TaskChips } from '../components/TaskChips'
import { TitleInput } from '../components/TitleInput'
import { useNewTaskDraft } from '../draft'
import { type UnsavedTask, unsavedTasks, useUnsavedTask } from '../unsaved'
import type { NewTaskPlace } from '../new-task'
import { NOTES_MAX, TITLE_MAX } from '../limits'

type FormProps = {
  onClose: () => void
  place: NewTaskPlace
  courses: readonly Course[]
  today: string
  timezone: string
  smartParsing: boolean
  /** Names the place of the drawer: a task that could not be saved opens it here again. */
  draftKey: string
  /** Resolves with the new task, or `undefined` when it was not saved. */
  onAdd: (body: TaskCreateInputBody) => Promise<unknown>
}

/** What the drawer opened for: a new task, or one that could not be saved. */
type Session = { key: string; unsaved: UnsavedTask | null }

const NEW: Session = { key: 'new', unsaved: null }

/**
 * A new task on a phone (M17), in a drawer from the bottom: the title, the notes and the same
 * chips as on a computer (date, priority, course, flag), starting from the list it is added to.
 * The keyboard's return adds it and keeps the drawer open for the next one; Add adds and closes.
 * Closed while a task typed in it could not be saved, it opens again with that task.
 */
export function NewTaskSheet({
  open,
  onClose,
  ...form
}: FormProps & {
  open: boolean
}) {
  const unsaved = useUnsavedTask(form.draftKey)
  // Kept while the drawer slides away, so its form stays the one that closes.
  const [session, setSession] = useState(NEW)
  const next = open ? NEW : unsaved && { key: `unsaved-${unsaved.id}`, unsaved }
  if (next && next.key !== session.key) setSession(next)
  const close = () => {
    if (!open && unsaved) unsavedTasks.remove(form.draftKey, unsaved.id)
    onClose()
  }
  return (
    <Drawer
      open={next !== null}
      onOpenChange={(shown) => {
        // Closed without adding: what was typed is dropped.
        if (!shown) close()
      }}
      showSwipeHandle
    >
      <DrawerContent>
        <DrawerHeader>
          <DrawerTitle className="sr-only">{m.tasks_new_row()}</DrawerTitle>
        </DrawerHeader>
        <NewTaskForm
          key={session.key}
          unsaved={session.unsaved}
          open={next !== null}
          onClose={close}
          {...form}
        />
      </DrawerContent>
    </Drawer>
  )
}

function NewTaskForm({
  unsaved,
  open,
  onClose,
  place,
  courses,
  today,
  timezone,
  smartParsing,
  draftKey,
  onAdd,
}: FormProps & { unsaved: UnsavedTask | null; open: boolean }) {
  const draft = useNewTaskDraft({
    place,
    draftKey,
    unsaved,
    open,
    courses,
    timezone,
    readCourse: true,
    enabled: smartParsing,
    onAdd,
  })
  return (
    <form
      className="flex min-h-0 flex-col gap-4 overflow-y-auto px-4 pb-[max(env(safe-area-inset-bottom),1rem)]"
      onSubmit={(event) => {
        event.preventDefault()
        if (draft.add()) onClose()
      }}
    >
      <div className="flex flex-col gap-1">
        <TitleInput
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- the drawer opens to type a task
          autoFocus
          value={draft.title}
          tokens={draft.tokens}
          onKeep={draft.keep}
          maxLength={TITLE_MAX}
          enterKeyHint="next"
          placeholder={m.tasks_new_row()}
          aria-label={m.tasks_new_row()}
          className="block h-11 w-full bg-transparent p-0 text-lg font-medium outline-none placeholder:text-muted-foreground"
          onChange={(event) => draft.setTitle(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || isComposing(event.nativeEvent)) return
            event.preventDefault()
            draft.add()
          }}
        />
        <Textarea
          value={draft.notes}
          maxLength={NOTES_MAX}
          placeholder={m.tasks_notes_label()}
          aria-label={m.tasks_notes_label()}
          className="min-h-0 resize-none border-0 bg-transparent px-0 py-0 text-base text-muted-foreground shadow-none focus-visible:ring-0 dark:bg-transparent"
          onChange={(event) => draft.setNotes(event.target.value)}
        />
      </div>
      <TaskChips
        task={draft.values}
        courses={courses}
        today={today}
        fromTitle={draft.fromTitle}
        overdue={draft.values.due_date !== null && draft.values.due_date < today}
        onChange={draft.change}
      />
      <Button type="submit" className="h-11" disabled={!draft.savedTitle}>
        {m.mobile_task_add()}
      </Button>
    </form>
  )
}
