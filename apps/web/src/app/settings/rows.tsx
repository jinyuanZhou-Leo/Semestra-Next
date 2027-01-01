import type { LucideIcon } from 'lucide-react'
import {
  Children,
  type ComponentProps,
  createContext,
  use,
  isValidElement,
  type ReactNode,
  type Ref,
  useId,
  useState,
} from 'react'
import { FieldError } from '@/ui/field'
import { Input } from '@/ui/input'
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemSeparator,
  ItemTitle,
} from '@/ui/item'
import { Label } from '@/ui/label'
import { LIST_FRAME, LIST_ROW, LIST_SEPARATOR } from '@/lib/list-row'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import { Textarea } from '@/ui/textarea'

// The building blocks of every settings section (M11 §5.1). A section is a heading, then one or
// more `SettingsGroup`s: a single rounded list whose rows put the name on the left and the
// control on the right, like System Settings. Sections use these instead of cards or ad-hoc
// item lists, so every kind of setting looks the same.

/** A titled part of a section: a small heading, an optional hint, then its list or editor. */
export function SettingsBlock({
  title,
  description,
  action,
  searchId,
  children,
}: SearchIdProp & {
  title: string
  description?: string
  /** A control for the whole block, at the end of the heading (e.g. "Add"). */
  action?: ReactNode
  children: ReactNode
}) {
  const target = useSearchTarget(searchId)
  return (
    <section aria-label={title} data-settings-block {...target} className="space-y-3">
      {/* A title without a description sits level with the action, not on its bottom edge. */}
      <div
        className={cn(
          'flex flex-wrap justify-between gap-x-3 gap-y-2',
          description ? 'items-end' : 'min-h-8 items-center',
        )}
      >
        <div>
          <h3 className="font-heading text-sm font-medium">{title}</h3>
          {description ? <p className="text-xs text-muted-foreground">{description}</p> : null}
        </div>
        {action}
      </div>
      {children}
    </section>
  )
}

/**
 * The rounded list that holds rows, with a hairline between them. `ItemGroup` widens its gap when
 * any row holds a small control (`has-data-[size=sm]`, e.g. a switch); the rows here sit flush
 * against their hairlines, so every gap is zeroed, or that space shows up under the row.
 */
export function SettingsGroup({ children, className, ...props }: ComponentProps<typeof ItemGroup>) {
  const rows = Children.toArray(children)
  return (
    // Not a list to screen readers: its rows are fields, not list items.
    <ItemGroup role={undefined} className={cn(LIST_FRAME, className)} data-settings-rows {...props}>
      {rows.map((row, index) => (
        // `toArray` keys every element, so the separator can share its row's key.
        <SeparatedRow key={isValidElement(row) ? row.key : index} first={index === 0}>
          {row}
        </SeparatedRow>
      ))}
    </ItemGroup>
  )
}

function SeparatedRow({ first, children }: { first: boolean; children: ReactNode }) {
  return (
    <>
      {first ? null : <ItemSeparator className={LIST_SEPARATOR} />}
      {children}
    </>
  )
}

/** A small note under a group: a limit, an estimate, what happens when nothing is chosen. */
export function SettingsNote({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <p id={id} className="text-xs text-muted-foreground">
      {children}
    </p>
  )
}

/** The id of the section around a row, which makes the rows' `searchId`s targets (`SectionFrame`). */
export const SearchSectionContext = createContext<string | undefined>(undefined)

/**
 * The attributes that make a row the target of a settings search result (M11 §5.2): its DOM id is
 * `<section>.<searchId>`, the `#hash` a result opens. `null` marks a row search leaves out on
 * purpose (the consistency test expects every row of a searchable section to say one or the
 * other). Rows outside a settings section get none. The rows here take a `searchId`; spread it on
 * a row built from `Item` directly.
 */
export function useSearchTarget(searchId: string | null | undefined) {
  const section = use(SearchSectionContext)
  if (searchId === null) return { 'data-search-skip': '' }
  if (!searchId || !section) return {}
  return { id: `${section}.${searchId}`, 'data-search-id': searchId }
}

/**
 * The `searchId` of a namespace form's field: `<namespace>.<field>`, so a form inside a custom
 * section cannot take the id of the section's own row of the same name.
 */
export const namespaceSearchId = (namespace: string, field: string) => `${namespace}.${field}`

type SearchIdProp = {
  /** The id of this row in its section's search rows (`SettingsSearchRow.id`); `null`: none. */
  searchId?: string | null
}

type RowProps = Omit<ComponentProps<typeof Item>, 'children' | 'title'> &
  SearchIdProp & {
    label: string
    description?: ReactNode
    /** Extra line under the description, e.g. where an inherited value comes from. */
    note?: ReactNode
    /** The control points `aria-labelledby` at this id; generated when left out. */
    labelId?: string
    /** The id of the control, when the label should focus it on click. */
    htmlFor?: string
    children: ReactNode | ((labelId: string) => ReactNode)
  }

const RowDescriptionContext = createContext<string | undefined>(undefined)

/**
 * The id of the help line of the `SettingRow` around a control, for its `aria-describedby`: a
 * screen reader then reads that line with the control's name.
 */
export function useRowDescription(): string | undefined {
  return use(RowDescriptionContext)
}

/** One setting: its name and a line of help on the left, the control on the right. */
export function SettingRow({
  label,
  description,
  note,
  labelId,
  htmlFor,
  searchId,
  children,
  ...props
}: RowProps) {
  const target = useSearchTarget(searchId)
  const generated = useId()
  const id = labelId ?? `${generated}-label`
  const descriptionId = description ? `${generated}-description` : undefined
  return (
    <Item data-settings-row {...props} {...target}>
      <ItemContent className="min-w-0 basis-40">
        <ItemTitle>
          <Label id={id} htmlFor={htmlFor}>
            {label}
          </Label>
        </ItemTitle>
        {description ? <ItemDescription id={descriptionId}>{description}</ItemDescription> : null}
        {note}
      </ItemContent>
      {/* The shared controls point `aria-describedby` at the help line (`useRowDescription`). */}
      <RowDescriptionContext value={descriptionId}>
        <ItemActions>{typeof children === 'function' ? children(id) : children}</ItemActions>
      </RowDescriptionContext>
    </Item>
  )
}

/**
 * A row that is just an action: opens something (the MCP tokens) or runs something (sign out).
 * Its text is the whole row; `destructive` turns it red. New entries of a list are added with a
 * button in the list's heading instead.
 */
export function ActionRow({
  icon: Icon,
  destructive,
  searchId,
  children,
  ...props
}: ComponentProps<'button'> &
  SearchIdProp & {
    icon?: LucideIcon
    destructive?: boolean
  }) {
  const target = useSearchTarget(searchId)
  return (
    <Item
      data-settings-row
      {...target}
      render={<button type="button" {...props} />}
      className={cn(
        LIST_ROW,
        'cursor-pointer font-medium disabled:pointer-events-none disabled:opacity-50',
        destructive ? 'text-destructive' : 'text-primary',
      )}
    >
      {Icon ? <Icon aria-hidden className="size-4" /> : null}
      {children}
    </Item>
  )
}

/** What a typed control of a row points at: the row's help line and, while there is one, its error. */
function useDescribedBy(errorId: string, error: string | null): string | undefined {
  const described = useRowDescription()
  return [described, error ? errorId : undefined].filter(Boolean).join(' ') || undefined
}

type TextRowProps = SearchIdProp & {
  label: string
  description?: string
  value: string
  onChange: (value: string) => void
  required?: boolean
  multiline?: boolean
  type?: 'text' | 'url' | 'password'
  autoComplete?: string
  maxLength?: number
  placeholder?: string
  /** The one-line input, to move the focus to it. */
  inputRef?: Ref<HTMLInputElement>
  /** Shown under the field, e.g. the server's validation message. */
  invalid?: string | null
}

/** A text setting saved as typed; `required` keeps an empty value from being sent. */
export function TextRow({ label, description, searchId, ...field }: TextRowProps) {
  const id = useId()
  return (
    <SettingRow
      searchId={searchId}
      label={label}
      description={description}
      labelId={`${id}-label`}
      htmlFor={`${id}-input`}
    >
      <TextField {...field} id={id} />
    </SettingRow>
  )
}

function TextField({
  id,
  value,
  onChange,
  required,
  multiline,
  type = 'text',
  autoComplete,
  maxLength,
  placeholder,
  inputRef,
  invalid,
}: Omit<TextRowProps, 'label' | 'description' | 'searchId'> & { id: string }) {
  const [text, setText] = useState(value)
  const error = invalid ?? (required && text.trim() === '' ? m.settings_text_required() : null)
  const describedBy = useDescribedBy(`${id}-error`, error)
  const props = {
    id: `${id}-input`,
    'aria-labelledby': `${id}-label`,
    'aria-describedby': describedBy,
    'aria-invalid': error !== null ? true : undefined,
    autoComplete,
    maxLength,
    placeholder,
    value: text,
    onChange: (event: { target: { value: string } }) => {
      setText(event.target.value)
      if (!(required && event.target.value.trim() === '')) onChange(event.target.value)
    },
  }
  return (
    <div className="flex flex-col items-end gap-1">
      {multiline ? (
        <Textarea {...props} className="w-80" rows={3} />
      ) : (
        <Input {...props} ref={inputRef} type={type} className="w-64" />
      )}
      <FieldError id={`${id}-error`} className="max-w-64 text-right text-xs">
        {error}
      </FieldError>
    </div>
  )
}

/** What is wrong with a typed number, in words; null when it can be saved. */
export function numberProblem(
  text: string,
  { min, max, nullable, integer }: NumberLimits,
): string | null {
  if (text.trim() === '') return nullable ? null : m.settings_number_invalid()
  const n = Number(text)
  if (!Number.isFinite(n) || (integer && !Number.isInteger(n))) return m.settings_number_invalid()
  if (min !== undefined && max !== undefined && (n < min || n > max)) {
    return m.settings_number_range({ min, max })
  }
  if (min !== undefined && n < min) return m.settings_number_min({ min })
  if (max !== undefined && n > max) return m.settings_number_max({ max })
  return null
}

type NumberLimits = { min?: number; max?: number; nullable?: boolean; integer?: boolean }

type NumberRowProps = SearchIdProp &
  NumberLimits & {
    label: string
    description?: string
    value: number | null
    onChange: (value: number | null) => void
    /** What an empty value stands for (a nullable value that follows something else). */
    placeholder?: string
  }

/** A number setting; values outside `min`..`max` are not sent. Empty means null when `nullable`. */
export function NumberRow({
  label,
  description,
  searchId,
  min = 0,
  max = 1000,
  ...field
}: NumberRowProps) {
  const id = useId()
  return (
    <SettingRow
      searchId={searchId}
      label={label}
      description={description}
      labelId={`${id}-label`}
      htmlFor={`${id}-input`}
    >
      <NumberField {...field} min={min} max={max} id={`${id}-input`} labelId={`${id}-label`} />
    </SettingRow>
  )
}

/** The input of a number setting, with what is wrong under it. */
export function NumberField({
  id,
  labelId,
  value,
  onChange,
  placeholder,
  disabled,
  error,
  ...limits
}: NumberLimits & {
  /** What is wrong with the value beside its limits (another field's); shown like theirs. */
  error?: string | null
  id: string
  labelId: string
  value: number | null
  onChange: (value: number | null) => void
  placeholder?: string
  disabled?: boolean
}) {
  const [text, setText] = useState(value == null ? '' : String(value))
  // Follow outside changes (a reset, a refetch) but never overwrite what is being typed.
  const [seen, setSeen] = useState(value)
  if (seen !== value) {
    setSeen(value)
    const typed = text.trim() === '' ? null : Number(text)
    if (typed !== value) setText(value == null ? '' : String(value))
  }
  const problem = numberProblem(text, limits) ?? error ?? null
  const describedBy = useDescribedBy(`${id}-error`, problem)
  return (
    <div className="flex flex-col items-end gap-1">
      <Input
        id={id}
        type="number"
        inputMode={limits.integer ? 'numeric' : 'decimal'}
        step={limits.integer ? 1 : 'any'}
        min={limits.min}
        max={limits.max}
        className="w-28"
        placeholder={placeholder}
        disabled={disabled}
        aria-labelledby={labelId}
        aria-describedby={describedBy}
        aria-invalid={problem ? true : undefined}
        value={text}
        onChange={(event) => {
          setText(event.target.value)
          if (numberProblem(event.target.value, limits) === null) {
            onChange(event.target.value.trim() === '' ? null : Number(event.target.value))
          }
        }}
      />
      <FieldError id={`${id}-error`} className="text-xs">
        {problem}
      </FieldError>
    </div>
  )
}
