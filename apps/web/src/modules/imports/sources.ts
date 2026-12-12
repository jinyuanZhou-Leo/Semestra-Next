import type { ImportSession, ItemOut, SourceOptions } from '@semestra/api-client'
import { CalendarDays, ClipboardPaste, FileText, Image, type LucideIcon } from 'lucide-react'
import type { AiPurpose } from '@/hooks/use-ai-status'
import { m } from '@/paraglide/messages'
import type { ImportSourceKind } from './types'

export type SourceKind = ImportSession['source_kind']

/** What a source that starts in the import dialog asks the user for (M08 §4). */
export type PickerSpec = {
  hint: () => string
  icon: LucideIcon
  /** The file types, as react-dropzone takes them (MIME type → extensions); undefined = pasted text. */
  accept?: Record<string, string[]>
  multiple?: boolean
  /** AI sources need a model for it. */
  purpose?: AiPurpose
}

/**
 * What each kind of import is, one row per `source_kind` (the server's `sources.SOURCES`), so a
 * new kind cannot be missed: its name, whether discarding it throws away work done by AI (a
 * reading, or what Sem built; an announcement's changes are not read again at all, M09 §4.3),
 * which `useWorthKeeping` asks to confirm, and, for the kinds the dialog starts, what it asks for.
 */
export type SourceSpec = {
  title: () => string
  readByAi: boolean
  picker?: PickerSpec
}

/** The table's type: the kinds the dialog starts (`ImportSourceKind`) must have a picker. */
type SourceTable = {
  [K in SourceKind]: K extends ImportSourceKind ? SourceSpec & { picker: PickerSpec } : SourceSpec
}

const IMAGES = {
  'image/png': ['.png'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/webp': ['.webp'],
}

export const SOURCES: SourceTable = {
  ics: {
    title: m.imports_source_ics,
    readByAi: false,
    picker: {
      hint: m.imports_source_ics_hint,
      icon: CalendarDays,
      accept: { 'text/calendar': ['.ics'] },
    },
  },
  syllabus: {
    title: m.imports_source_syllabus,
    readByAi: true,
    picker: {
      hint: m.imports_source_syllabus_hint,
      icon: FileText,
      accept: {
        'application/pdf': ['.pdf'],
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['.docx'],
        'application/vnd.openxmlformats-officedocument.presentationml.presentation': ['.pptx'],
        'text/plain': ['.txt'],
        'text/markdown': ['.md'],
        ...IMAGES,
      },
      multiple: true,
      purpose: 'extraction',
    },
  },
  timetable_image: {
    title: m.imports_source_timetable,
    readByAi: true,
    picker: {
      hint: m.imports_source_timetable_hint,
      icon: Image,
      accept: { ...IMAGES, 'application/pdf': ['.pdf'] },
      purpose: 'vision',
    },
  },
  text: {
    title: m.imports_source_text,
    readByAi: true,
    picker: {
      hint: m.imports_source_text_hint,
      icon: ClipboardPaste,
      purpose: 'extraction',
    },
  },
  paste: { title: m.imports_dates_title, readByAi: true },
  lms: { title: m.imports_source_lms, readByAi: false },
  agent: { title: m.imports_source_agent, readByAi: true },
  lms_announcement: { title: m.imports_source_lms_announcement, readByAi: true },
}

/** The picker of a source the dialog starts (`ImportSourceKind`). */
export function pickerOf(kind: ImportSourceKind): PickerSpec {
  return SOURCES[kind].picker
}

/** Whether the dialog starts this kind itself (files or text to read), as opposed to a module. */
export function hasPicker(kind: string): kind is ImportSourceKind {
  return kind in SOURCES && SOURCES[kind as SourceKind].picker !== undefined
}

export type ReadMode = NonNullable<SourceOptions['only']>

/**
 * What a `source_meta.only` value means (the server's `sources.READ_MODES`), one row per value of
 * the API's type, so no code compares the string.
 */
export type ReadModeSpec = {
  /** Its line in the status bar. */
  statusTitle: () => string
  /** The title of its review. */
  reviewTitle: () => string
  /** What a read that finds nothing to change says. */
  upToDate: () => string
  /** The dialog starts it with a picker of its source (else it starts it elsewhere and only reviews). */
  picker: { title: () => string; hint: () => string } | null
  /** The review is the short list of the course's field changes, not the items. */
  courseFieldsOnly: boolean
}

export const READ_MODES: Record<ReadMode, ReadModeSpec> = {
  course_info: {
    statusTitle: m.imports_course_info_title,
    reviewTitle: m.imports_course_info_review_title,
    upToDate: m.imports_up_to_date,
    picker: null,
    courseFieldsOnly: true,
  },
  dates: {
    statusTitle: m.imports_dates_title,
    reviewTitle: m.imports_dates_title,
    upToDate: m.imports_up_to_date_imported,
    picker: { title: m.imports_dates_title, hint: m.imports_dates_hint },
    courseFieldsOnly: false,
  },
}

/**
 * The mode of a session's or request's `source_meta` (a session's is a free-form object in the
 * API's types, so its `only` is checked against the table), undefined for the default.
 */
export function readModeOf(meta: { only?: unknown } | undefined): ReadMode | undefined {
  const only = meta?.only
  return typeof only === 'string' && only in READ_MODES ? (only as ReadMode) : undefined
}

export function readMode(meta: { only?: unknown } | undefined): ReadModeSpec | undefined {
  const only = readModeOf(meta)
  return only ? READ_MODES[only] : undefined
}

/**
 * Course files a syllabus import can read: files M07 parses (or is about to). The import waits
 * for one still being processed.
 */
export function readableCourseFile(item: ItemOut): boolean {
  return item.kind === 'file' && item.doc_status !== 'unsupported' && item.doc_status !== 'failed'
}
