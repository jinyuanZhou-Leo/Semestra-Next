import { Upload } from 'lucide-react'
import { useState } from 'react'
import { formatDate } from '@/lib/format'
import { FilePicker } from '@/modules/files/components/FilePicker'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/ui/dialog'
import { readableCourseFile } from '../sources'

/** File names that are most likely the syllabus; they come first and say so. */
const SYLLABUS_NAME = /syllabus|outline|course[ _-]?info|大纲|教学大纲/i

/** Which file to read a course's details from (M08 §6.1): one of the course's, or a new one. */
export function ReadFileDialog({
  open,
  onOpenChange,
  courseId,
  onPick,
  onUpload,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  courseId: string
  onPick: (itemId: string) => void
  /** Opens the system's file window; the file chosen there is read at once. */
  onUpload: () => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        {/* Mounted with each opening, so nothing stays chosen from the last one. */}
        <PickFile
          courseId={courseId}
          close={() => onOpenChange(false)}
          onPick={onPick}
          onUpload={onUpload}
        />
      </DialogContent>
    </Dialog>
  )
}

function PickFile({
  courseId,
  close,
  onPick,
  onUpload,
}: {
  courseId: string
  close: () => void
  onPick: (itemId: string) => void
  onUpload: () => void
}) {
  const [selected, setSelected] = useState<readonly string[]>([])
  const chosen = selected[0]
  return (
    <>
      <DialogHeader>
        <DialogTitle>{m.imports_course_info_title()}</DialogTitle>
        <DialogDescription>{m.imports_course_info_description()}</DialogDescription>
      </DialogHeader>
      <FilePicker
        courseId={courseId}
        mode="single"
        filter={readableCourseFile}
        suggest={(file) => SYLLABUS_NAME.test(file.display_name)}
        selected={selected}
        onChange={setSelected}
        meta={(file) =>
          SYLLABUS_NAME.test(file.display_name)
            ? m.imports_course_info_syllabus()
            : formatDate(file.created_at, { short: true })
        }
        emptyTitle={m.imports_course_files_empty()}
        className="h-96 max-h-[50dvh]"
      />
      <DialogFooter>
        <Button variant="outline" className="sm:mr-auto" onClick={onUpload}>
          <Upload aria-hidden />
          {m.imports_course_info_upload()}
        </Button>
        <Button variant="outline" onClick={close}>
          {m.common_cancel()}
        </Button>
        <Button disabled={!chosen} onClick={() => (chosen ? onPick(chosen) : undefined)}>
          {m.imports_course_info_start()}
        </Button>
      </DialogFooter>
    </>
  )
}
