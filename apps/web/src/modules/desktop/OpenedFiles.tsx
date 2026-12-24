import type { DesktopOpenedFile } from '@semestra/desktop-bridge'
import { useLocation } from '@tanstack/react-router'
import { useEffect, useEffectEvent } from 'react'
import { toast } from 'sonner'
import { useCommandContext } from '@/app/commands/context'
import { desktopApp } from '@/lib/desktop'
import { useAddCourseOptions } from '@/modules/academics/add-courses'
import { useCourses, useTerms } from '@/modules/academics/queries'
import { useViewedTerm } from '@/modules/academics/viewing-term'
import { openImport } from '@/modules/imports/launcher'
import { leaveEditing } from '@/modules/tasks/components/editor-exit'
import { m } from '@/paraglide/messages'
import { inDialog } from './in-dialog'

const KINDS = {
  pdf: { source: 'syllabus', type: 'application/pdf', several: true },
  ics: { source: 'ics', type: 'text/calendar', several: false },
} as const

const kindOf = (name: string) => (/\.ics$/i.test(name) ? 'ics' : 'pdf')

/** Says that what the user opens has to wait for now, and for what: it is not taken yet. */
export function useOpenedWait(message: string | null) {
  useEffect(() => {
    const app = desktopApp()?.files
    if (!app || message === null) return
    const say = async () => {
      if (await app.hasOpened()) toast.info(message, { id: 'opened-files', duration: 10_000 })
    }
    void say()
    return app.onOpened(() => void say())
  }, [message])
}

/**
 * Files the user opened with the desktop app (dropped on its icon, "Open with") start an import
 * (M08 §6.1), into the course on screen or else the term. Its dialog says which; the user presses
 * "Read" and reviews, as for any import. Files opened before a page is there wait for one.
 */
export function OpenedFiles({ programId }: { programId: string }) {
  const { scope } = useCommandContext()
  const pathname = useLocation({ select: (l) => l.pathname })
  const { term, loaded } = useViewedTerm(programId, pathname)
  const { sources, importFrom } = useAddCourseOptions(programId, term?.id ?? '')
  const terms = useTerms(programId)
  const read = useCourses(programId)
  const courses = read.data?.items
  const courseId = scope?.kind === 'course' ? scope.courseId : undefined
  const ready = loaded && courses !== undefined
  const failed = !ready && (terms.isError || read.isError)
  useOpenedWait(failed ? m.desktop_opened_not_loaded() : null)

  const start = useEffectEvent((opened: readonly DesktopOpenedFile[]) => {
    for (const { name, data } of opened)
      if (!data) toast.error(m.desktop_opened_unreadable({ name }))
    const readable = opened.flatMap(({ name, data }) => (data ? [{ name, data }] : []))
    if (!readable[0]) return
    if (inDialog()) return void toast.info(m.desktop_opened_in_dialog())
    const kind = kindOf(readable[0].name)
    const { source, type, several } = KINDS[kind]
    const alike = readable.filter(({ name }) => kindOf(name) === kind)
    const files = (several ? alike : alike.slice(0, 1)).map(
      ({ name, data }) => new File([data as Uint8Array<ArrayBuffer>], name, { type }),
    )
    const course = courses?.find(({ id }) => id === courseId)
    const wizard = sources.find(({ id }) => id === `imports.${source}`)
    if (!course && !term) return void toast.info(m.desktop_opened_no_term())
    if (files.length < readable.length) toast.info(m.desktop_opened_rest(), { duration: 10_000 })
    leaveEditing()
    if (course) {
      void openImport({
        programId,
        source,
        target: { kind: 'course', course_id: course.id },
        mode: 'direct',
        files,
        into: course.code ?? course.title,
      })
    } else if (term && wizard) void importFrom(wizard, { files, into: term.name })
  })

  useEffect(() => {
    const app = desktopApp()?.files
    if (!ready || !app) return
    const take = () => void app.takeOpened().then((opened) => start(opened))
    take()
    return app.onOpened(take)
  }, [ready])
  return null
}
