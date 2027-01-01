import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import type { ReactElement } from 'react'
import { expect, test } from 'vitest'
import { academicsHandlers, defaultWorld } from '@/modules/academics/test-data'
import CoursesMobilePage from '@/modules/academics/mobile/CoursesMobilePage'
import CourseFilesMobile from '@/modules/files/mobile/CourseFilesMobile'
import CourseGradeSection from '@/modules/grading/mobile/CourseGradeSection'
import CourseGradesMobile from '@/modules/grading/mobile/CourseGradesMobile'
import GradeSummarySection from '@/modules/grading/mobile/GradeSummarySection'
import AnnouncementsMobile from '@/modules/lms/mobile/AnnouncementsMobile'
import CourseClassesSection from '@/modules/schedule/mobile/CourseClassesSection'
import TodayAgenda from '@/modules/schedule/mobile/TodayAgenda'
import CourseTasksSection from '@/modules/tasks/mobile/CourseTasksSection'
import TasksMobilePage from '@/modules/tasks/mobile/TasksMobilePage'
import { API, renderWithRouter, server } from '@/test-utils'

const program = { kind: 'program', programId: 'p1' } as const
const course = { kind: 'course', programId: 'p1', courseId: 'c1' } as const
const ids = { programId: 'p1', courseId: 'c1' }

/** Every phone screen that reads something: a failed read says so and can be tried again (M17). */
test.each<[string, ReactElement]>([
  ['today', <TodayAgenda key="today" scope={program} />],
  ['tasks', <TasksMobilePage key="tasks" scope={program} />],
  ['courses', <CoursesMobilePage key="courses" scope={program} />],
  ['grade summary', <GradeSummarySection key="summary" programId="p1" termId={undefined} />],
  ['course files', <CourseFilesMobile key="files" scope={course} />],
  ['course grades', <CourseGradesMobile key="grades" scope={course} />],
  ['course grade', <CourseGradeSection key="grade" {...ids} />],
  ['course classes', <CourseClassesSection key="classes" {...ids} />],
  ['course tasks', <CourseTasksSection key="course-tasks" {...ids} />],
  ['announcements', <AnnouncementsMobile key="announcements" scope={course} />],
])('%s: a failed read offers a retry', async (_, element) => {
  const reads: string[] = []
  server.use(
    http.get(`${API}/*`, ({ request }) => {
      reads.push(request.url)
      return HttpResponse.json({ error: { code: 'common.not_found' } }, { status: 404 })
    }),
    ...academicsHandlers(defaultWorld()),
  )
  renderWithRouter(element)
  const retry = (await screen.findAllByRole('button', { name: 'Retry' }))[0]!
  const before = reads.length
  await userEvent.click(retry)
  await waitFor(() => expect(reads.length).toBeGreaterThan(before))
})
