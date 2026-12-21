import type { AgentScope, Course, Suggestion } from '@semestra/api-client'
import { agentSuggestionListOptions } from '@semestra/api-client/react-query'
import { useQuery } from '@tanstack/react-query'
import { MessageCircleQuestion } from 'lucide-react'
import { courseLabel } from '@/modules/academics/color'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import type { MessageReference } from '../prompt'

/**
 * The question in the small model's words, or the template for its fact. Deadlines name their
 * course rather than the item's own title, so the question reads in the interface language.
 */
function wording(s: Suggestion, course: Course | undefined): string {
  if (s.text) return s.text
  const label = course ? courseLabel(course) : ''
  switch (s.code) {
    case 'overdue':
      return label
        ? m.assistant_suggestion_overdue_course({ course: label })
        : m.assistant_suggestion_overdue()
    case 'due_today':
      return label
        ? m.assistant_suggestion_due_today_course({ course: label })
        : m.assistant_suggestion_due_today()
    case 'due_tomorrow':
      return label
        ? m.assistant_suggestion_due_tomorrow_course({ course: label })
        : m.assistant_suggestion_due_tomorrow()
    case 'due_soon':
      return label
        ? m.assistant_suggestion_due_soon_course({ course: label })
        : m.assistant_suggestion_due_soon()
    case 'classes_today':
      return m.assistant_suggestion_classes_today()
    case 'import_syllabus':
      return m.assistant_suggestion_import_syllabus({ course: s.params?.course ?? '' })
    case 'grade_target':
      return m.assistant_suggestion_grade_target({ course: s.params?.course ?? '' })
    case 'term_gpa':
      return m.assistant_suggest_term_gpa()
    case 'gpa':
      return m.assistant_suggest_gpa()
    default:
      return m.assistant_suggest_week_deadlines()
  }
}

/** The course the question names becomes an `@` reference, so Sem need not guess which. */
function asPrompt(
  text: string,
  course: Course | undefined,
): { text: string; references: MessageReference[] } {
  const label = course ? courseLabel(course) : ''
  const at = label ? text.indexOf(label) : -1
  if (!course || at < 0) return { text, references: [] }
  return {
    text: `${text.slice(0, at)}@${text.slice(at)}`,
    references: [{ kind: 'course', id: course.id, label }],
  }
}

/**
 * Starting points above the input of a new conversation (M12 §6.1): from what is due, today's
 * classes and the gradebook, in the light-task model's words when the account allows it.
 */
export function SuggestionChips({
  scope,
  courses,
  disabled,
  onPick,
}: {
  scope: AgentScope
  courses: Course[]
  disabled: boolean
  onPick: (prompt: { text: string; references: MessageReference[] }) => void
}) {
  const { data } = useQuery({
    ...agentSuggestionListOptions({
      query: { program_id: scope.program_id, term_id: scope.term_id },
    }),
    // Deadlines and grades change without an event for this list.
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
  })
  // Holds the row's height while loading, so the input does not jump.
  if (!data) return <div className="h-8" aria-hidden />
  return (
    <PromptStarters
      starters={data.items.flatMap((s, i, all) => {
        const course = courses.find((c) => c.id === s.course_id)
        const text = wording(s, course)
        // Two deadlines of one course on the same day read the same: one button.
        const earlier = all.slice(0, i).some(
          (o) =>
            wording(
              o,
              courses.find((c) => c.id === o.course_id),
            ) === text,
        )
        return earlier ? [] : [{ key: s.key, label: text, ...asPrompt(text, course) }]
      })}
      disabled={disabled}
      onPick={onPick}
    />
  )
}

/** A starting point: its button's words, and the question it sends. */
export type PromptStarter = {
  key: string
  label: string
  text: string
  references: MessageReference[]
}

/** Starting points listed under the input of a new conversation, one question a row. */
export function PromptStarters({
  starters,
  disabled,
  onPick,
}: {
  starters: readonly PromptStarter[]
  disabled: boolean
  onPick: (prompt: { text: string; references: MessageReference[] }) => void
}) {
  return (
    <ul className="flex flex-col divide-y divide-border/60 px-1 pt-3">
      {starters.map((s) => (
        <li key={s.key}>
          <Button
            variant="ghost"
            className="h-auto w-full justify-start gap-2.5 px-2.5 py-2.5 text-left font-normal whitespace-normal text-muted-foreground hover:text-foreground"
            disabled={disabled}
            onClick={() => onPick({ text: s.text, references: s.references })}
          >
            <MessageCircleQuestion aria-hidden className="text-muted-foreground" />
            {s.label}
          </Button>
        </li>
      ))}
    </ul>
  )
}
