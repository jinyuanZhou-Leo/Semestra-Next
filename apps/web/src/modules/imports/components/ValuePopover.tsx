import type { ImportItem, Issue } from '@semestra/api-client'
import { CircleAlert, CircleCheck, ScanSearch } from 'lucide-react'
import { type ReactElement, type ReactNode, useState } from 'react'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { ScrollArea } from '@/ui/scroll-area'
import { Popover, PopoverContent, PopoverTrigger } from '@/ui/popover'
import { issueText, unsureFields } from '../labels'
import { evidenceFor, LOOKS_RIGHT, SourceQuote, useConfirmUnsure } from './Evidence'
import { FieldsForm } from './ItemEditor'

/**
 * What clicking a value of a review row opens (M08 §6.2), the one way to check and change it:
 * the words it was read from, its fields to edit, and, when it was read uncertainly, "Looks
 * right" (changing it counts as checking it too). An issue on it is said first.
 */
export function ValuePopover({
  item,
  fields,
  also = [],
  editable,
  issues = [],
  destination = false,
  defaultOpen = false,
  onOpenChange,
  trigger,
  label,
  children,
}: {
  item: ImportItem
  /** The fields it edits, and whose words it shows. */
  fields: readonly string[]
  /** Fields it vouches for whose inputs are elsewhere (a name edited in place). */
  also?: readonly string[]
  editable: boolean
  issues?: Issue[]
  /** An assessment's or to-do's "Import to" (on its title). */
  destination?: boolean
  /** Opened by "N to check". */
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  /** The element it opens from (a chip, the title). */
  trigger: ReactElement
  /** The trigger's content. */
  label: ReactNode
  /** More, before the fields (an announcement's words, a change's old → new). */
  children?: ReactNode
}) {
  const confirm = useConfirmUnsure(item)
  const vouched = [...fields, ...also]
  const current = item.decision === 'accept' && !item.result ? unsureFields(item, vouched) : []
  // While open it keeps what it opened with, so checking or fixing a value does not change its
  // height: "Looks right" stays (and closes it), a fixed issue is ticked rather than removed.
  const [open, setOpen] = useState(defaultOpen)
  const [held, setHeld] = useState(() => ({ unsure: current, issues }))
  const unsure = open ? held.unsure : current
  const shownIssues = open ? held.issues : issues
  const evidence = evidenceFor(item, unsure.length > 0 ? unsure : vouched)
  const page = evidence?.page
  const change = (next: boolean) => {
    if (next) setHeld({ unsure: current, issues })
    setOpen(next)
    onOpenChange?.(next)
  }
  return (
    <Popover open={open} onOpenChange={change}>
      <PopoverTrigger onClick={(event) => event.stopPropagation()} render={trigger}>
        {label}
        {unsure.length > 0 ? <span className="sr-only">{m.imports_unsure()}</span> : null}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[26rem] gap-3 text-sm">
        {/* A long change or quote scrolls; "Looks right" stays in view below it. */}
        <ScrollArea>
          <div className="flex flex-col gap-3">
            {shownIssues.length > 0 ? (
              <ul className="space-y-1">
                {shownIssues.map((issue) => {
                  const fixed = !issues.some((i) => i.code === issue.code)
                  const Icon = fixed ? CircleCheck : CircleAlert
                  return (
                    <li
                      key={issue.code}
                      className={cn(
                        'flex gap-2',
                        fixed ? 'text-muted-foreground' : 'text-destructive',
                      )}
                    >
                      <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
                      {issueText(issue)}
                    </li>
                  )
                })}
              </ul>
            ) : null}
            {unsure.length > 0 || evidence ? (
              <div className="space-y-2">
                {unsure.length > 0 ? (
                  <p className="flex items-center gap-1.5 font-medium text-warning">
                    <ScanSearch aria-hidden className="size-4" />
                    {page ? m.imports_unsure_page({ page }) : m.imports_unsure()}
                  </p>
                ) : (
                  <p className="text-muted-foreground">
                    {page ? m.imports_quote_page({ page }) : m.imports_quote()}
                  </p>
                )}
                {evidence ? (
                  <SourceQuote evidence={evidence} />
                ) : (
                  <p className="text-muted-foreground">{m.imports_unsure_no_quote()}</p>
                )}
              </div>
            ) : null}
            {children}
            {fields.length > 0 || destination ? (
              <FieldsForm item={item} keys={fields} editable={editable} destination={destination} />
            ) : null}
          </div>
        </ScrollArea>
        {unsure.length > 0 && editable ? (
          <div className="flex justify-end">
            <Button
              variant="outline"
              size="sm"
              className={LOOKS_RIGHT}
              disabled={confirm.pending}
              onClick={() => {
                confirm.run(unsure)
                change(false)
              }}
            >
              {m.imports_unsure_ok()}
            </Button>
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}
