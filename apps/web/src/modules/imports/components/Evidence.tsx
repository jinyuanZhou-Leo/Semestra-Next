import type { Evidence as EvidenceData } from '@semestra/api-client'
import type { ImportItem } from '../types'
import { ExternalLink, Quote, ScanSearch } from 'lucide-react'
import { Suspense, useState } from 'react'
import { apiUrl } from '@/lib/api-extras'
import { cn } from '@/lib/utils'
import { useDialogTarget } from '@/lib/dialog-target'
import { toastError } from '@/lib/errors'
import { preload, preloadableNamed } from '@/app/extensions'
import type { PreviewTarget } from '@/modules/files/components/PreviewDialog'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/tooltip'
import { trackEdit, useItemUpdate } from '../queries'

// The preview (Markdown, math, PDF) is for clicks only; it loads when its button is hovered.
const PreviewDialog = preloadableNamed(
  () => import('@/modules/files/components/PreviewDialog'),
  'PreviewDialog',
)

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
export function SourceQuote({ evidence }: { evidence: EvidenceData }) {
  const preview = useDialogTarget<PreviewTarget>()
  // Mounted by the first click on the button (which preloads it on hover), so it never loads while
  // the popover opens.
  const [opened, setOpened] = useState(false)
  const url = sourceUrl(evidence)
  const fileItemId = evidence.file_item_id
  return (
    <>
      {/* A long quote is cut short where the source can be opened, so the fields stay close. */}
      <blockquote
        className={cn(
          'border-l-2 pl-3 whitespace-pre-wrap text-muted-foreground',
          (fileItemId || url) && 'line-clamp-6',
        )}
      >
        {evidence.quote}
      </blockquote>
      {fileItemId || url ? (
        <div className="flex">
          {fileItemId ? (
            <Button
              variant="link"
              className="h-auto p-0"
              onPointerEnter={() => void preload(PreviewDialog)}
              onFocus={() => void preload(PreviewDialog)}
              onClick={() => {
                setOpened(true)
                preview.show({
                  itemId: fileItemId,
                  page: evidence.page ?? undefined,
                  terms: quoteTerms(evidence.quote ?? ''),
                })
              }}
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
      {fileItemId && opened ? (
        <Suspense fallback={null}>
          <PreviewDialog target={preview.target} {...preview.props} />
        </Suspense>
      ) : null}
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

/** A value read uncertainly: yellow, like its "Looks right". */
export const UNSURE_CHIP =
  'bg-warning/20 hover:bg-warning/30 dark:bg-warning/25 dark:hover:bg-warning/35'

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
}

/**
 * The words a value was read from: the field's own quote, else one that says it too (a date as
 * the source wrote it), else the item's own line (its title's, or the sentence a change was read from); null when
 * none of these was quoted. Another value's words never stand in for it.
 */
export function evidenceFor(item: ImportItem, fields: readonly string[]): EvidenceData | null {
  // A patch's own fields are quoted beside each of them (`PatchEditor`); for all of it, only
  // the sentence it was read from speaks.
  if (fields.length === 0) return item.evidence.change?.quote ? item.evidence.change : null
  const keys = [
    ...fields,
    ...fields.flatMap((f) => RELATED[f] ?? []),
    'title',
    'name',
    'code',
    // A change read from an announcement: the sentence that says all of it (M09 §4.3).
    'change',
  ]
  for (const key of keys) {
    const evidence = item.evidence[key]
    if (evidence?.quote) return evidence
  }
  return null
}
