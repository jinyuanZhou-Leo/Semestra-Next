import {
  CalendarClock,
  CalendarCog,
  CalendarSearch,
  ClipboardList,
  FileInput,
  FileSearch,
  GraduationCap,
  ListTodo,
  type LucideIcon,
  PenLine,
  School,
  SquareSlash,
  Target,
} from 'lucide-react'

/** Each built-in skill's icon in the `/` menu, by what it works on; others get the menu's own. */
const ICONS: Record<string, LucideIcon> = {
  'manage-tasks': ListTodo,
  'answer-from-course-files': FileSearch,
  'schedule-routine': CalendarClock,
  'manage-terms-and-courses': GraduationCap,
  'use-lms': School,
  'grade-planning': Target,
  'setup-gradebook': ClipboardList,
  'record-grades': PenLine,
  'import-from-documents': FileInput,
  'answer-schedule-questions': CalendarSearch,
  'edit-class-schedule': CalendarCog,
}

export function skillIcon(name: string): LucideIcon {
  return ICONS[name] ?? SquareSlash
}
