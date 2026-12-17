import type { Course } from '@semestra/api-client'
import { BookOpen, CalendarRange, FileText, Minimize2 } from 'lucide-react'
import { createContext, createElement, use } from 'react'
import { preload } from '@/app/extensions'
import { useDialogTarget } from '@/lib/dialog-target'
import { inkColor } from '@/lib/subject-color'
import { courseColor } from '@/modules/academics/color'
import { cn } from '@/lib/utils'
import { PreviewDialog } from '@/modules/files/preview'
import type { Chip } from '../prompt'
import { skillIcon } from '../skill-icons'
import { OnDemand } from '@/components/OnDemand'

/** The Program's courses, for the colour of course chips. */
export const ChipCourses = createContext<readonly Course[]>([])

/**
 * A skill, `/compact`, or a course, term or file inside the text (M12 §6.1): in the input, where it is
 * removed as a whole, and in the sent message.
 */
export function RefChip({ chip, selected = false }: { chip: Chip; selected?: boolean }) {
  const courses = use(ChipCourses)
  const course = chip.kind === 'course' ? courses.find((c) => c.id === chip.id) : undefined
  return (
    <span
      data-chip={chip.kind}
      className={cn(
        'mx-px inline-flex h-5 max-w-full items-center gap-1 rounded-md px-1.5 align-[-0.25em] text-[0.8125rem] font-medium whitespace-nowrap select-none [&>svg]:size-3.5 [&>svg]:shrink-0',
        chip.kind === 'skill' || chip.kind === 'command'
          ? 'bg-primary/12 text-primary dark:bg-primary/35 dark:text-foreground'
          : 'bg-foreground/7 text-foreground',
        selected && 'ring-2 ring-ring/50',
      )}
    >
      {chip.kind === 'skill' ? (
        createElement(skillIcon(chip.id), { 'aria-hidden': true })
      ) : chip.kind === 'command' ? (
        <Minimize2 aria-hidden />
      ) : chip.kind === 'term' ? (
        <CalendarRange aria-hidden />
      ) : chip.kind === 'file' ? (
        <FileText aria-hidden />
      ) : (
        <BookOpen
          aria-hidden
          style={course ? { color: inkColor(courseColor(course)) } : undefined}
        />
      )}
      <span className="truncate">{chip.label}</span>
    </span>
  )
}

/** A file chip of a sent message: opens the file's preview (loaded on hover, mounted once opened). */
export function FileRefChip({ chip }: { chip: Chip }) {
  const preview = useDialogTarget<{ itemId: string }>()
  return (
    <>
      <button
        type="button"
        className="max-w-full cursor-pointer rounded-md outline-none hover:[&>span]:bg-foreground/12 focus-visible:ring-3 focus-visible:ring-ring/50"
        onClick={() => preview.show({ itemId: chip.id })}
        onPointerEnter={() => void preload(PreviewDialog)}
        onFocus={() => void preload(PreviewDialog)}
      >
        <RefChip chip={chip} />
      </button>
      {preview.target ? (
        <OnDemand open={preview.open} onFailed={preview.close}>
          <PreviewDialog target={preview.target} {...preview.props} />
        </OnDemand>
      ) : null}
    </>
  )
}
