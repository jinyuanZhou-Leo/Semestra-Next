import type { Evidence as EvidenceData, ImportItem } from '@semestra/api-client'
import { ExternalLink, Quote, ScanSearch } from 'lucide-react'
import type { ReactNode } from 'react'
import { apiUrl } from '@/lib/api-extras'
import { useDialogTarget } from '@/lib/dialog-target'
import { toastError } from '@/lib/errors'
import { PreviewDialog, type PreviewTarget } from '@/modules/files/components/PreviewDialog'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/tooltip'
import { cn } from '@/lib/utils'
import { unsureFields } from '../labels'
import { trackEdit, useItemUpdate } from '../queries'

/** Link to the uploaded file, at the page for PDFs (course files open in the M07 preview). */
export function sourceUrl(evidence: EvidenceData): string | null {
  if (!evidence.upload_id) return null
  const page = evidence.page ? `#page=${evidence.page}` : ''
  return `${apiUrl(`/imports/uploads/${evidence.upload_id}/content`)}${page}`
}

/** The quote's lines, highlighted in the preview (a PDF's text comes a line at a time). */
function quoteTerms(quote: string): string[] {
  return quote
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length >= 3)
}

/**
 * The quote a value was read from, with a way to the source: a course file opens in the M07
 * preview at that page with the quote highlighted; an upload opens as is.
 */
function SourceQuote({ evidence }: { evidence: EvidenceData }) {
  const preview = useDialogTarget<PreviewTarget>()
  const url = sourceUrl(evidence)
  const fileItemId = evidence.file_item_id
  return (
    <>
      <blockquote className="border-l-2 pl-3 whitespace-pre-wrap text-muted-foreground">
        {evidence.quote}
      </blockquote>
      {fileItemId || url ? (
        <div className="flex">
          {fileItemId ? (
            <Button
              variant="link"
              className="h-auto p-0"
              onClick={() =>
                preview.show({
                  itemId: fileItemId,
                  page: evidence.page ?? undefined,
                  terms: quoteTerms(evidence.quote ?? ''),
                })
              }
            >
              {m.imports_evidence_open()}
            </Button>
          ) : url ? (
            <Button
              variant="link"
              className="h-auto p-0"
              nativeButton={false}
              render={
                <a
                  href={url}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={m.imports_evidence_open()}
                />
              }
            >
              {m.imports_evidence_open()}
              <ExternalLink aria-hidden />
            </Button>
          ) : null}
        </div>
      ) : null}
      {fileItemId ? <PreviewDialog target={preview.target} {...preview.props} /> : null}
    </>
  )
}

/** "Where this came from": the page and quote the value was read from (M08 §6.2). */
export function EvidenceButton({ evidence, field }: { evidence?: EvidenceData; field: string }) {
  if (!evidence?.quote) return null
  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={m.imports_evidence_aria({ field })}
                  className="text-muted-foreground"
                />
              }
            />
          }
        >
          <Quote aria-hidden />
        </TooltipTrigger>
        <TooltipContent>{m.imports_evidence()}</TooltipContent>
      </Tooltip>
      <PopoverContent className="w-80 space-y-2 text-sm">
        {evidence.page ? (
          <p className="text-muted-foreground">
            {m.imports_evidence_page({ page: evidence.page })}
          </p>
        ) : null}
        <SourceQuote evidence={evidence} />
      </PopoverContent>
    </Popover>
  )
}

/** "Looks right": keeps the values as read, which takes their marks off. */
export function useConfirmUnsure(item: ImportItem) {
  const save = useItemUpdate({ onError: toastError })
  const run = (confirmed: string[]) =>
    void trackEdit(
      save
        .mutateAsync({
          path: { session_id: item.session_id, item_id: item.id },
          body: { confirmed },
        })
        .catch(() => undefined), // reported by onError
    )
  return { run, pending: save.isPending }
}

/** Beside a field's label in an opened item: this value is worth a look. */
export function UnsureIcon({ unsure }: { unsure: boolean }) {
  if (!unsure) return null
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex text-warning" />}>
        <ScanSearch aria-hidden className="size-3.5" />
        <span className="sr-only">{m.imports_unsure()}</span>
      </TooltipTrigger>
      <TooltipContent>{m.imports_unsure()}</TooltipContent>
    </Tooltip>
  )
}

/** "Looks right": the yellow of the values it clears. */
export const LOOKS_RIGHT =
  'border-transparent bg-warning/20 text-foreground hover:bg-warning/30 dark:border-transparent dark:bg-warning/25 dark:hover:bg-warning/35'

/** A value under a review row's title, as a task's chips. */
export const CHIP =
  'inline-flex h-6 max-w-full items-center gap-1 rounded-full bg-muted px-2 text-xs text-foreground'

/** Where a value is also said when it has no quote of its own (a date as written, its line). */
const RELATED: Record<string, readonly string[]> = {
  due_date: ['due_text'],
  due_time: ['due_date', 'due_text'],
  date: ['date_text'],
  start_time: ['date', 'date_text'],
  end_time: ['start_time', 'date', 'date_text'],
  weekday: ['weeks_text'],
  weight: ['weight_total'],
}

/**
 * The words a value was read from: the field's own quote, else one that says it too (a date as
 * the source wrote it), else the item's own line (its title's); null only when the source was
 * not quoted at all.
 */
export function evidenceFor(item: ImportItem, fields: readonly string[]): EvidenceData | null {
  const keys = [
    ...fields,
    ...fields.flatMap((f) => RELATED[f] ?? []),
    'title',
    'name',
    'code',
    ...Object.keys(item.evidence),
  ]
  for (const key of keys) {
    const evidence = item.evidence[key]
    if (evidence?.quote) return evidence
  }
  return null
}

/**
 * A value of a row that was read uncertainly (M08 §6.2): tinted (a chip) or underlined (a
 * title), so it is seen without opening the row. Hovering or clicking shows the words it was
 * read from; "Looks right" keeps it as it is (it is no longer marked), "Edit" opens the row.
 * Nothing stops importing it unchecked. A value read with certainty is `fallback`.
 */
export function UnsureMark({
  item,
  fields,
  variant,
  editable,
  onEdit,
  fallback,
  children,
}: {
  item: ImportItem
  /** The fields this value is made of. */
  fields: readonly string[]
  variant: 'chip' | 'text'
  editable: boolean
  onEdit: () => void
  fallback: ReactNode
  children: ReactNode
}) {
  const confirm = useConfirmUnsure(item)
  const unsure = item.decision === 'accept' && !item.result ? unsureFields(item, fields) : []
  if (unsure.length === 0) return fallback
  const evidence = evidenceFor(item, unsure)
  return (
    <Popover>
      <PopoverTrigger
        openOnHover
        delay={200}
        onClick={(event) => event.stopPropagation()}
        nativeButton={variant === 'chip'}
        render={
          variant === 'chip' ? (
            // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- labelled by the value it wraps
            <button
              type="button"
              className={cn(
                CHIP,
                'bg-warning/20 outline-none hover:bg-warning/30 focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-warning/25 dark:hover:bg-warning/35',
              )}
            />
          ) : (
            <span className="truncate underline decoration-warning decoration-dotted decoration-2 underline-offset-4" />
          )
        }
      >
        {children}
        <span className="sr-only">{m.imports_unsure()}</span>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-80 space-y-2 text-sm"
        onClick={(event) => event.stopPropagation()}
      >
        <p className="flex items-center gap-1.5 font-medium text-warning">
          <ScanSearch aria-hidden className="size-3.5" />
          {evidence?.page ? m.imports_unsure_page({ page: evidence.page }) : m.imports_unsure()}
        </p>
        {evidence ? (
          <SourceQuote evidence={evidence} />
        ) : (
          <p className="text-muted-foreground">{m.imports_unsure_no_quote()}</p>
        )}
        {editable ? (
          <div className="flex justify-end gap-2 pt-1">
            <Button variant="ghost" size="sm" onClick={onEdit}>
              {m.imports_unsure_edit()}
            </Button>
            <Button
              variant="outline"
              size="sm"
              className={LOOKS_RIGHT}
              disabled={confirm.pending}
              onClick={() => confirm.run(unsure)}
            >
              {m.imports_unsure_ok()}
            </Button>
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}
