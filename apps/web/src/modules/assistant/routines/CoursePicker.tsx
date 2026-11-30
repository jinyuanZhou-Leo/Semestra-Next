import { ChevronDown } from 'lucide-react'
import { courseColor, courseLabel } from '@/modules/academics/color'
import { useCourses } from '@/modules/academics/queries'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Command, CommandGroup, CommandItem, CommandList, CommandSeparator } from '@/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/ui/popover'

export type CourseChoice = {
  /** null: every course of the Program. */
  courseIds: string[] | null
  /** With chosen courses: also the to-dos of no course (`due_soon` only). */
  inbox: boolean
}

/**
 * Which courses an event routine looks at (M12 自动任务): all of them, or a few, each with its
 * colour; for to-dos coming due also "Inbox" (the to-dos of no course).
 */
export function CoursePicker({
  programId,
  value,
  onChange,
  withInbox,
  labelId,
}: {
  programId: string
  value: CourseChoice
  onChange: (value: CourseChoice) => void
  withInbox: boolean
  labelId: string
}) {
  const courses = useCourses(programId).data?.items ?? []
  const chosen = new Set(value.courseIds ?? [])
  const count = chosen.size + (withInbox && value.inbox ? 1 : 0)
  const only = count === 1 ? courses.find((c) => chosen.has(c.id)) : undefined
  const label =
    value.courseIds === null
      ? m.routines_courses_all()
      : only
        ? courseLabel(only)
        : count === 1
          ? m.tasks_view_inbox()
          : m.routines_courses_count({ count })

  // Never leaves nothing chosen: taking off the last one goes back to all courses.
  const toggle = (id: string) => {
    const next = new Set(chosen)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    onChange(
      next.size === 0 && !(withInbox && value.inbox)
        ? { courseIds: null, inbox: false }
        : { courseIds: [...next], inbox: value.inbox },
    )
  }
  const toggleInbox = () => {
    const inbox = !value.inbox
    onChange(
      chosen.size === 0 && !inbox
        ? { courseIds: null, inbox: false }
        : { courseIds: [...chosen], inbox },
    )
  }

  return (
    <Popover>
      <PopoverTrigger
        render={
          // Looks like the other choices of the dialog (`ChoiceControl`'s select).
          <Button
            type="button"
            variant="ghost"
            aria-labelledby={labelId}
            className="w-44 justify-between gap-1.5 rounded-3xl bg-input/50 px-3 font-normal hover:bg-input/70 aria-expanded:bg-input/70"
          />
        }
      >
        <span className="truncate">{label}</span>
        <ChevronDown aria-hidden className="text-muted-foreground" />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-60 p-1">
        <Command>
          <CommandList>
            <CommandGroup>
              <CommandItem
                value="all"
                data-checked={value.courseIds === null}
                onSelect={() => onChange({ courseIds: null, inbox: false })}
              >
                {m.routines_courses_all()}
              </CommandItem>
            </CommandGroup>
            <CommandSeparator />
            <CommandGroup>
              {courses.map((course) => (
                <CommandItem
                  key={course.id}
                  value={course.id}
                  data-checked={chosen.has(course.id)}
                  onSelect={() => toggle(course.id)}
                >
                  <span
                    aria-hidden
                    className="size-2 shrink-0 rounded-full"
                    style={{ backgroundColor: courseColor(course) }}
                  />
                  <span className="truncate">{courseLabel(course)}</span>
                </CommandItem>
              ))}
              {withInbox ? (
                <CommandItem
                  value="inbox"
                  data-checked={value.courseIds !== null && value.inbox}
                  onSelect={toggleInbox}
                >
                  <span
                    aria-hidden
                    className="size-2 shrink-0 rounded-full bg-muted-foreground/40"
                  />
                  {m.tasks_view_inbox()}
                </CommandItem>
              ) : null}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
