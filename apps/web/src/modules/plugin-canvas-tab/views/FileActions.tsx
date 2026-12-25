import { lmsFileSaveToCourse } from '@semestra/api-client'
import { Download, FolderInput } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { IconAction } from '@/components/IconAction'
import { errorCode, toastError } from '@/lib/errors'
import { fileContentUrl } from '@/modules/lms/content/file-url'
import { m } from '@/paraglide/messages'
import { useCanvasPage } from '../context'
import { Button } from '@/ui/button'

/** "Save in Semestra": the file keeps a copy in the course's files (M07), the one it
 * already has there or a new one, and keeps following the platform like the course's own. */
export function useSaveToCourse(fileId: string, name: string) {
  const { courseId } = useCanvasPage()
  const [saving, setSaving] = useState(false)
  const save = () => {
    setSaving(true)
    lmsFileSaveToCourse({
      path: { course_id: courseId, file_id: fileId },
      body: {},
      throwOnError: true,
    })
      .then(
        ({ data }) => {
          // Not stored yet: a copy of a file already in the course's files is being stored in
          // place, and the status bar shows that job (and its failure).
          if (data.stored) toast.success(m.canvas_tab_file_saved({ name: data.name || name }))
        },
        (error: unknown) => {
          if (errorCode(error) === 'lms.feature_unsupported') {
            toast.error(m.canvas_tab_file_save_unavailable())
          } else toastError(error)
        },
      )
      .then(
        () => setSaving(false),
        () => setSaving(false),
      )
  }
  return { saving, save }
}

/** Download and save buttons of a file; its name opens the preview. */
export function FileActions({ fileId, name }: { fileId: string; name: string }) {
  const { courseId } = useCanvasPage()
  const { saving, save } = useSaveToCourse(fileId, name)
  return (
    <div className="flex shrink-0 items-center">
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={m.canvas_tab_file_download({ name })}
        nativeButton={false}
        // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- labelled by `aria-label`
        render={<a href={fileContentUrl(courseId, fileId, true)} download={name} />}
      >
        <Download aria-hidden />
      </Button>
      <IconAction
        label={m.canvas_tab_file_save({ name })}
        tooltip={m.canvas_tab_file_save_short()}
        disabled={saving}
        onClick={save}
      >
        <FolderInput aria-hidden />
      </IconAction>
    </div>
  )
}
