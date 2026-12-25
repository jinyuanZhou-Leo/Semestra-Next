import { Plus } from 'lucide-react'
import type { CardProps } from '@/app/extensions'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { AddCoursesMenu } from '../components/AddCoursesMenu'

/** "Add course" in the term's Courses card header, as every card adds from its header. */
export default function TermCoursesActions({ scope }: CardProps) {
  if (scope.kind !== 'term') return null
  return (
    <AddCoursesMenu
      programId={scope.programId}
      termId={scope.termId}
      align="end"
      trigger={
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={m.academics_course_add()}
          className="text-muted-foreground"
        >
          <Plus aria-hidden />
        </Button>
      }
    />
  )
}
