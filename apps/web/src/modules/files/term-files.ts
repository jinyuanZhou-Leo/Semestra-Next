import type { Course, FilesItemList } from '@semestra/api-client'
import { type UseQueryResult, useQueries } from '@tanstack/react-query'
import { courseLabel } from '@/modules/academics/color'
import { courseFilesOptions } from './queries'

/**
 * The files of every course of a term, for the term's files page (M07 §6.2): its top level and a
 * course opened in it search the term and preview its files through this one place.
 */
export type TermFiles = {
  courses: readonly Course[]
  /** Each course's files, in the order of `courses`. */
  lists: readonly UseQueryResult<FilesItemList>[]
  /** The lists loaded so far. */
  loaded: readonly FilesItemList[]
  courseName: (courseId: string) => string
  /** Whether the file is gone from the term; known only once every course's files are loaded. */
  gone: (fileId: string | null) => boolean
}

export function useTermFiles(courses: readonly Course[]): TermFiles {
  const lists = useQueries({ queries: courses.map((course) => courseFilesOptions(course.id)) })
  const loaded = lists.flatMap((q) => (q.data ? [q.data] : []))
  const byCourse = new Map(courses.map((c) => [c.id, c]))
  return {
    courses,
    lists,
    loaded,
    courseName: (courseId) => {
      const course = byCourse.get(courseId)
      return course ? courseLabel(course) : ''
    },
    gone: (fileId) =>
      fileId !== null &&
      lists.every((q) => q.data) &&
      !loaded.some((list) => list.items.some((i) => i.id === fileId)),
  }
}
