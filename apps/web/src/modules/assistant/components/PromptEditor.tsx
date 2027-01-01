import type { AgentSkillInfo, Course, FileMatch, Term } from '@semestra/api-client'
import { agentSkillListOptions, filesItemSearchOptions } from '@semestra/api-client/react-query'
import { Popover } from '@base-ui/react/popover'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Extension, type JSONContent, type Range } from '@tiptap/core'
import { Document } from '@tiptap/extension-document'
import { HardBreak } from '@tiptap/extension-hard-break'
import { Mention } from '@tiptap/extension-mention'
import { Paragraph } from '@tiptap/extension-paragraph'
import { Text } from '@tiptap/extension-text'
import { Placeholder, UndoRedo } from '@tiptap/extensions'
import { Fragment, type Node as PmNode, type Schema, Slice } from '@tiptap/pm/model'
import { type EditorState, Plugin, Selection } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import {
  EditorContent,
  type NodeViewProps,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  useEditor,
} from '@tiptap/react'
import { BookOpen, CalendarRange, Minimize2 } from 'lucide-react'
import { createElement } from 'react'
import {
  type ClipboardEvent,
  type KeyboardEvent,
  type Ref,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useState,
} from 'react'
import { usePinyinMatch } from '@/app/commands/pinyin'
import { rank } from '@/app/commands/rank'
import { useDebounced } from '@/hooks/use-debounced'
import { isComposing } from '@/lib/composing'
import { cn } from '@/lib/utils'
import { courseLabel } from '@/modules/academics/color'
import { courseTermId } from '@/modules/academics/queries'
import { fileIcon } from '@/modules/files/kinds'
import { m } from '@/paraglide/messages'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandList,
  CommandShortcut,
} from '@/ui/command'
import { skillTitle } from '../labels'
import { skillIcon } from '../skill-icons'
import { type Chip, chipNode, chipOf, type PromptValue, readPrompt } from '../prompt'
import { termsCurrentFirst, useProgramEntities } from '../scope'
import { ChipCourses, RefChip } from './RefChip'

/** The editable area's look, shared with the composer's stand-in while the editor is created. */
export const PROMPT_CLASS =
  'max-h-48 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 min-h-12 w-full overflow-y-auto px-3 py-2.5 text-base leading-6 wrap-break-word whitespace-pre-wrap outline-none md:text-sm [&_.is-editor-empty:first-child]:before:pointer-events-none [&_.is-editor-empty:first-child]:before:float-left [&_.is-editor-empty:first-child]:before:h-0 [&_.is-editor-empty:first-child]:before:text-muted-foreground [&_.is-editor-empty:first-child]:before:content-[attr(data-placeholder)]'

/** Taller than the chat input (merged over its heights). */
const TALL_CLASS = 'min-h-36 max-h-96'

/** `/compact`: what the `/` menu offers besides skills. */
const COMPACT = '/compact'

type Option =
  | { id: string; kind: 'compact' }
  | { id: string; kind: 'skill'; skill: AgentSkillInfo }
  | { id: string; kind: 'course'; course: Course }
  | { id: string; kind: 'term'; term: Term }
  | { id: string; kind: 'file'; file: FileMatch; course: Course | undefined }

/** `start`: nothing but spaces comes before it, so `/compact` can be offered. */
type OpenMenu = { char: '/' | '@'; query: string; range: Range; start: boolean }

/** At most this many of each group are listed. */
const PER_GROUP = 4
/** Files the server sends for a query, ranked here like the rest of the menu. */
const FILE_MATCHES = 20

const openMenu = (char: '/' | '@', props: { query: string; range: Range }): OpenMenu => ({
  char,
  query: props.query,
  range: props.range,
  start: props.range.from === 1,
})

export type PromptEditorHandle = {
  /** Replaces what is written; null empties the input. */
  setContent: (doc: JSONContent | null) => void
  /** What is written now, before `onChange` has re-rendered the caller (null before it exists). */
  read: () => PromptValue | null
  /** Puts `/compact` first in place of a skill, keeping the text. */
  startCompact: () => void
}

/**
 * `@` also works right after Chinese or Japanese text and full-width punctuation, where no space
 * comes before it; `a@b` still does not open the menu. Checked in `allow`: Tiptap's
 * `allowedPrefixes` takes single characters, not ranges.
 */
const AFTER_CJK = /^[\s\u3000-\u30ff\u3400-\u9fff\uf900-\ufaff\uff00-\uffef]?$/

function OptionLabel({ option }: { option: Option }) {
  const [icon, label, hint] =
    option.kind === 'compact'
      ? [<Minimize2 key="i" aria-hidden />, m.assistant_compact(), COMPACT]
      : option.kind === 'skill'
        ? [
            createElement(skillIcon(option.skill.name), { key: 'i', 'aria-hidden': true }),
            skillTitle(option.skill.title, option.skill.name),
            null,
          ]
        : option.kind === 'course'
          ? [<BookOpen key="i" aria-hidden />, courseLabel(option.course), option.course.title]
          : option.kind === 'term'
            ? [<CalendarRange key="i" aria-hidden />, option.term.name, null]
            : [
                createElement(fileIcon({ kind: 'file', mime_type: option.file.mime_type }), {
                  key: 'i',
                  'aria-hidden': true,
                }),
                option.file.display_name,
                option.course ? courseLabel(option.course) : null,
              ]
  return (
    <>
      {icon}
      <span className="truncate">{label}</span>
      {hint ? <CommandShortcut className="truncate tracking-normal">{hint}</CommandShortcut> : null}
    </>
  )
}

function MenuGroup({
  heading,
  options,
  onPick,
}: {
  heading: string
  options: Option[]
  onPick: (option: Option) => void
}) {
  if (options.length === 0) return null
  return (
    <CommandGroup heading={heading}>
      {options.map((option) => (
        <CommandItem
          key={option.id}
          value={option.id}
          onMouseDown={(event) => event.preventDefault()}
          onSelect={() => onPick(option)}
        >
          <OptionLabel option={option} />
        </CommandItem>
      ))}
    </CommandGroup>
  )
}

function ChipView({ node }: NodeViewProps) {
  const chip = chipOf(node.attrs)
  return <NodeViewWrapper as="span">{chip ? <RefChip chip={chip} /> : null}</NodeViewWrapper>
}

const chipOfOption = (option: Option): Chip =>
  option.kind === 'compact'
    ? { kind: 'command', id: 'compact', label: m.assistant_compact() }
    : option.kind === 'skill'
      ? {
          kind: 'skill',
          id: option.skill.name,
          label: skillTitle(option.skill.title, option.skill.name),
        }
      : option.kind === 'course'
        ? { kind: 'course', id: option.course.id, label: courseLabel(option.course) }
        : option.kind === 'term'
          ? { kind: 'term', id: option.term.id, label: option.term.name }
          : { kind: 'file', id: option.file.id, label: option.file.display_name }

const isCompact = (node: PmNode | null | undefined) =>
  node?.type.name === 'mention' && chipOf(node.attrs)?.kind === 'command'

/**
 * A pasted `/compact` becomes text: it comes from the `/` menu, first in the input. The rest of a
 * paste only holds what the input does (paragraphs, line breaks, text and chips).
 */
function compactAsText(content: Fragment, schema: Schema): Fragment {
  const nodes: PmNode[] = []
  content.forEach((node) => {
    if (isCompact(node)) nodes.push(schema.text(`/${String(node.attrs.label)}`))
    else nodes.push(node.isLeaf ? node : node.copy(compactAsText(node.content, schema)))
  })
  return Fragment.fromArray(nodes)
}

/** The `/compact` chip that starts the input. */
function compactNode(doc: PmNode): PmNode | null {
  const first = doc.firstChild?.firstChild
  return isCompact(first) ? (first ?? null) : null
}

/** After `/compact` with nothing else written: what the text is for. */
const CompactHint = Extension.create({
  name: 'compactHint',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          decorations(state) {
            const first = state.doc.firstChild
            if (state.doc.childCount !== 1 || !first) return null
            let compact = false
            let written = false
            first.forEach((node) => {
              if (node.type.name === 'mention' && chipOf(node.attrs)?.kind === 'command') {
                compact = true
              } else if (node.type.name !== 'text' || node.text?.trim()) {
                written = true
              }
            })
            if (!compact || written) return null
            const hint = () => {
              const span = document.createElement('span')
              span.className = 'pointer-events-none text-muted-foreground'
              span.textContent = m.assistant_compact_placeholder()
              return span
            }
            return DecorationSet.create(state.doc, [
              Decoration.widget(1 + first.content.size, hint, { side: 1, key: 'compact-hint' }),
            ])
          },
        },
      }),
    ]
  },
})

/**
 * The text input of the assistant (M12 §6.1), written with chips: `/` picks skills (any number,
 * anywhere) or `/compact` (first in the input, alone), `@` a course, term or course file (its term
 * becomes where the assistant works). Chips go as a whole with Backspace and copy as `/name` or
 * `@name`. Enter sends (with `onEnter`; without it, as in a form, Enter breaks the line) and
 * Shift+Enter breaks the line; input methods keep their own Enter. Files pasted go to `onFiles`.
 */
export function PromptEditor({
  ref,
  label,
  placeholder,
  programId,
  slash = false,
  canCompact = false,
  disabled = false,
  focusOnMount = false,
  initialContent,
  put,
  menuSide = 'top',
  tall = false,
  className,
  onChange,
  onEnter,
  onEscape,
  onFiles,
}: {
  ref?: Ref<PromptEditorHandle>
  label: string
  placeholder?: string
  programId: string | undefined
  /** Offers skills (and `/compact` when `canCompact`) with `/`. */
  slash?: boolean
  canCompact?: boolean
  disabled?: boolean
  /** Takes the focus when it appears, with the caret after the text. */
  focusOnMount?: boolean
  /** What the input starts with. */
  initialContent?: JSONContent | null
  /** Replaces what is written each time it changes, as soon as the editor is there. */
  put?: JSONContent | null
  /** Where the menu opens when there is room: above the input, or below it. */
  menuSide?: 'top' | 'bottom'
  /** Room for a longer text from the start (a routine's prompt), not one line. */
  tall?: boolean
  className?: string
  onChange: (value: PromptValue, doc: JSONContent) => void
  /** Enter without Shift; leave it out for an input where Enter starts a new line. */
  onEnter?: () => void
  onEscape?: () => void
  onFiles?: (files: File[]) => void
}) {
  const id = useId()
  const [menu, setMenu] = useState<OpenMenu | null>(null)
  const [active, setActive] = useState(0)
  const skills =
    useQuery({ ...agentSkillListOptions(), staleTime: 5 * 60_000, enabled: slash }).data?.items ??
    []
  const { terms, courses } = useProgramEntities(programId)
  // Skills already in the input are not offered again.
  const [pickedSkills, setPickedSkills] = useState<string[]>([])
  // Found by name on the server while `@` is being typed, once the typing pauses; the last list
  // stays while the next loads.
  const fileQuery = useDebounced(menu?.char === '@' ? menu.query : '', 150)
  const courseFiles =
    useQuery({
      ...filesItemSearchOptions({
        path: { program_id: programId ?? '' },
        query: { query: fileQuery, limit: FILE_MATCHES },
      }),
      enabled: Boolean(programId) && menu?.char === '@',
      placeholderData: keepPreviousData,
    }).data?.items ?? []

  // Chinese input methods type `、` for `/` and `＠` for `@` in their punctuation modes.
  const trigger = (char: string, menuChar: '/' | '@') => ({
    char,
    items: () => [],
    allowedPrefixes: menuChar === '@' ? null : undefined,
    // After `/compact` the text says what to keep: no skills.
    allow: ({ state, range }: { state: EditorState; range: Range }) =>
      AFTER_CJK.test(state.doc.textBetween(Math.max(0, range.from - 1), range.from)) &&
      (menuChar === '@' || (slash && compactNode(state.doc) === null)),
    render: () => ({
      onStart: (props: { query: string; range: Range }) => {
        setMenu(openMenu(menuChar, props))
        setActive(0)
      },
      onUpdate: (props: { query: string; range: Range }) => {
        setMenu(openMenu(menuChar, props))
        setActive(0)
      },
      onExit: () => setMenu(null),
    }),
  })

  const editor = useEditor({
    extensions: [
      Document,
      Paragraph,
      Text,
      HardBreak,
      UndoRedo,
      CompactHint,
      ...(placeholder ? [Placeholder.configure({ placeholder })] : []),
      Mention.extend({
        addNodeView: () => ReactNodeViewRenderer(ChipView, { as: 'span' }),
        // Mentions copied from other apps stay their text: only this input's chips are chips.
        parseHTML: () => [
          {
            tag: 'span[data-type="mention"]',
            getAttrs: (element) =>
              chipOf({ id: element.dataset.id, label: element.dataset.label }) ? null : false,
          },
        ],
      }).configure({
        deleteTriggerWithBackspace: true,
        renderText: ({ node }) => `${node.attrs.mentionSuggestionChar}${node.attrs.label}`,
        suggestions: [trigger('/', '/'), trigger('、', '/'), trigger('@', '@'), trigger('＠', '@')],
      }),
    ],
    content: initialContent ?? undefined,
    // Starts with the caret after the text.
    // Focused by the layout effect below: Tiptap's own `autofocus` focuses a tick and a frame
    // later, taking the focus back from wherever the user has moved it since (Esc to the file).
    autofocus: false,
    editable: !disabled,
    editorProps: {
      transformPasted: (slice, view) =>
        new Slice(compactAsText(slice.content, view.state.schema), slice.openStart, slice.openEnd),
      attributes: {
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-autocomplete': 'list',
        'aria-label': label,
        'data-slot': 'input-group-control',
        class: cn(PROMPT_CLASS, tall && TALL_CLASS),
      },
    },
    onUpdate: ({ editor: e }) => {
      const doc = e.getJSON()
      const value = readPrompt(doc)
      setPickedSkills(value.references.flatMap((r) => (r.kind === 'skill' ? [r.id] : [])))
      onChange(value, doc)
    },
  })

  type Candidate = { key: string; title: string; keywords: string[]; option: Option }
  const commands: Candidate[] = []
  const references: Candidate[] = []
  const fileCandidates: Candidate[] = []
  if (menu?.char === '/') {
    if (canCompact && menu.start) {
      const option: Option = { id: 'compact', kind: 'compact' }
      commands.push({ key: option.id, title: m.assistant_compact(), keywords: ['compact'], option })
    }
    for (const s of skills) {
      if (!s.command || pickedSkills.includes(s.name)) continue
      const option: Option = { id: `skill-${s.name}`, kind: 'skill', skill: s }
      commands.push({
        key: option.id,
        title: skillTitle(s.title, s.name),
        keywords: [s.command.slice(1)],
        option,
      })
    }
  } else if (menu) {
    // The current term's courses and the current term come first; the rest keep their order.
    const currentTerms = new Set(terms.filter((t) => t.is_current).map((t) => t.id))
    const inCurrent = (course: Course) => currentTerms.has(courseTermId(course, terms, undefined))
    const ordered = [...courses.filter(inCurrent), ...courses.filter((c) => !inCurrent(c))]
    for (const course of ordered) {
      const option: Option = { id: `course-${course.id}`, kind: 'course', course }
      references.push({
        key: option.id,
        title: courseLabel(course),
        keywords: [course.code ?? '', course.title, course.alias ?? ''],
        option,
      })
    }
    for (const term of termsCurrentFirst(terms)) {
      const option: Option = { id: `term-${term.id}`, kind: 'term', term }
      references.push({ key: option.id, title: term.name, keywords: [], option })
    }
    for (const file of courseFiles) {
      const course = courses.find((c) => c.id === file.course_id)
      const option: Option = { id: `file-${file.id}`, kind: 'file', file, course }
      fileCandidates.push({ key: option.id, title: file.display_name, keywords: [], option })
    }
  }
  // Matched like the command palette: prefixes first, then substrings and pinyin initials (the
  // dictionary loads when Latin letters are typed over Chinese names).
  const { initials, awaiting } = usePinyinMatch(
    [...commands, ...references, ...fileCandidates],
    menu?.query ?? '',
  )
  const ranked = (candidates: Candidate[], limit: number) =>
    menu
      ? rank(candidates, menu.query, [], initials)
          .slice(0, limit)
          .map((c) => c.option)
      : []
  // In the order they are listed: the arrow keys follow it.
  const shown = [
    ...ranked(commands, 8),
    ...ranked(references, PER_GROUP),
    ...ranked(fileCandidates, PER_GROUP),
  ]
  const current = shown[Math.min(active, shown.length - 1)]
  // Nothing to show yet because the dictionary is not in: the menu stays open with a loading row,
  // and Enter does not send what was typed to Sem.
  const waiting = Boolean(menu) && awaiting && shown.length === 0

  // Tiptap keeps the editable state it was created with.
  useEffect(() => {
    if (!editor) return
    if (editor.isEditable === disabled) editor.setEditable(!disabled, false)
    if (disabled) editor.view.dom.setAttribute('aria-disabled', 'true')
    else editor.view.dom.removeAttribute('aria-disabled')
  }, [editor, disabled])

  // The input takes the focus as it appears, caret at the end, so the first keystroke already
  // lands in it.
  useLayoutEffect(() => {
    if (!focusOnMount || !editor) return
    const { state, view } = editor
    view.dispatch(state.tr.setSelection(Selection.atEnd(state.doc)))
    view.focus()
  }, [editor, focusOnMount])

  // An effect, not the editor's first content: Tiptap reads that once, when it creates the editor,
  // and may replace an editor that has just been created (then this runs for the new one).
  useEffect(() => {
    if (editor && put) editor.commands.setContent(put, { emitUpdate: true })
  }, [editor, put])

  // The menu and its highlighted choice are announced from the input while it is open.
  const currentId = current?.id
  useEffect(() => {
    const dom = editor?.view.dom
    if (!dom) return
    const item =
      currentId === undefined
        ? null
        : document
            .getElementById(`${id}-menu`)
            ?.querySelector(`[cmdk-item][data-value="${currentId}"]`)
    if (currentId !== undefined) dom.setAttribute('aria-controls', `${id}-menu`)
    else dom.removeAttribute('aria-controls')
    if (item?.id) dom.setAttribute('aria-activedescendant', item.id)
    else dom.removeAttribute('aria-activedescendant')
  }, [editor, id, currentId])

  useImperativeHandle(ref, () => ({
    setContent: (doc) => editor?.commands.setContent(doc ?? '', { emitUpdate: true }),
    read: () => (editor ? readPrompt(editor.getJSON()) : null),
    startCompact: () => {
      if (!editor) return
      const compact = chipNode({ kind: 'command', id: 'compact', label: m.assistant_compact() })
      if (compactNode(editor.state.doc)) editor.commands.focus('end')
      else
        editor
          .chain()
          .insertContentAt(1, [compact, { type: 'text', text: ' ' }])
          .focus('end')
          .run()
    },
  }))

  /** Replaces the `/…` or `@…` being typed with the choice. */
  function pick(option: Option) {
    if (!menu || !editor) return
    editor
      .chain()
      .focus()
      .insertContentAt(menu.range, [chipNode(chipOfOption(option)), { type: 'text', text: ' ' }])
      .run()
  }

  function onKeyDownCapture(event: KeyboardEvent<HTMLDivElement>) {
    // Chinese and Japanese input methods confirm a candidate with Enter.
    if (isComposing(event.nativeEvent)) return
    const handled = () => {
      event.preventDefault()
      event.stopPropagation()
    }
    if (waiting && (event.key === 'Enter' || event.key === 'Tab')) {
      handled()
      return
    }
    if (shown.length > 0) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        handled()
        const step = event.key === 'ArrowDown' ? 1 : -1
        setActive((i) => (Math.min(i, shown.length - 1) + step + shown.length) % shown.length)
        return
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        handled()
        if (current) pick(current)
        return
      }
      // Escape closes the menu in the editor.
      if (event.key === 'Escape') return
    }
    if (event.key === 'Escape' && onEscape) {
      handled()
      onEscape()
    } else if (event.key === 'Enter' && !event.shiftKey && onEnter) {
      handled()
      onEnter()
    }
  }

  function onPasteCapture(event: ClipboardEvent<HTMLDivElement>) {
    const files = [...event.clipboardData.files]
    if (files.length > 0 && onFiles) {
      event.preventDefault()
      event.stopPropagation()
      onFiles(files)
    }
  }

  return (
    <ChipCourses value={courses}>
      {/* Over the page, along the input box (the input group around it, or the editor's own box
          in a form): a message being edited sits in a list that cuts off what overflows it. Focus
          stays in the input. */}
      <Popover.Root open={shown.length > 0 || waiting}>
        <Popover.Portal>
          <Popover.Positioner
            anchor={() =>
              editor?.view.dom.closest('[data-slot="input-group"]') ??
              editor?.view.dom.parentElement ??
              null
            }
            side={menuSide}
            sideOffset={8}
            className="isolate z-50"
          >
            <Popover.Popup initialFocus={false} finalFocus={false} className="outline-none">
              <Command
                shouldFilter={false}
                value={current?.id ?? ''}
                className="h-auto w-(--anchor-width) rounded-2xl border shadow-md"
              >
                <CommandList
                  id={`${id}-menu`}
                  aria-label={
                    menu?.char === '/' ? m.assistant_skills_menu() : m.assistant_mentions_menu()
                  }
                >
                  {waiting ? <CommandEmpty>{m.common_loading()}</CommandEmpty> : null}
                  {menu?.char === '/' ? (
                    <>
                      <MenuGroup
                        heading={m.assistant_commands_menu()}
                        options={shown.filter((o) => o.kind === 'compact')}
                        onPick={pick}
                      />
                      <MenuGroup
                        heading={m.assistant_skills_menu()}
                        options={shown.filter((o) => o.kind === 'skill')}
                        onPick={pick}
                      />
                    </>
                  ) : (
                    <>
                      <MenuGroup
                        heading={m.assistant_references_menu()}
                        options={shown.filter((o) => o.kind === 'course' || o.kind === 'term')}
                        onPick={pick}
                      />
                      <MenuGroup
                        heading={m.assistant_files_menu()}
                        options={shown.filter((o) => o.kind === 'file')}
                        onPick={pick}
                      />
                    </>
                  )}
                </CommandList>
              </Command>
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
      <EditorContent
        editor={editor}
        className={className}
        onKeyDownCapture={onKeyDownCapture}
        onPasteCapture={onPasteCapture}
      />
    </ChipCourses>
  )
}
