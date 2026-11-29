import type { Course, TaskList } from '@semestra/api-client'

/**
 * The rule of a task's term (M05 §3), as the pickers apply it so they only offer what the server
 * accepts: a term's list takes only tasks of courses in that term, and a course's task only goes
 * in lists of the course's terms (or lists shared by every term).
 */
export function coursesForList(
  courses: readonly Course[],
  list: Pick<TaskList, 'term_id'> | undefined,
): readonly Course[] {
  const term = list?.term_id
  return term ? courses.filter((c) => c.term_ids.includes(term)) : courses
}

/** The lists a task of `course` may go in (see `coursesForList`). */
export function listsForCourse<L extends Pick<TaskList, 'term_id'>>(
  lists: readonly L[],
  course: Pick<Course, 'term_ids'> | undefined,
): readonly L[] {
  return course ? lists.filter((l) => !l.term_id || course.term_ids.includes(l.term_id)) : lists
}
