import { type CanvasPage, CanvasPageContext } from '../context'
import { FilePreviewDialog } from './FilePreview'

const nothing = () => undefined

/** The preview of a Canvas file in a window of its own (`openCanvasFileWindow`). */
export function FilePreviewWindow({ fileId, ...course }: { fileId: string } & CourseIds) {
  return (
    <CanvasPageContext value={{ ...course, go: nothing, openFile: nothing, title: '' }}>
      <FilePreviewDialog
        fileId={fileId}
        open
        onOpenChange={nothing}
        onOpenChangeComplete={nothing}
      />
    </CanvasPageContext>
  )
}

type CourseIds = Pick<CanvasPage, 'programId' | 'courseId'>
