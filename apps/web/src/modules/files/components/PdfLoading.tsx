import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { Skeleton } from '@/ui/skeleton'

/** Widths of the placeholder lines: a heading, then a paragraph. */
const LINES = ['w-2/5', 'w-full', 'w-full', 'w-11/12', 'w-full', 'w-3/4', 'w-full', 'w-5/6']

/**
 * What a PDF shows until its first page is read: a blank page where the first page will be, the
 * same size (as wide as the view, at most 960px, A4 until the file says otherwise), so the page
 * takes its place without moving. Shared by the viewer's code loading and the file loading.
 */
export function PdfLoading({ children }: { children?: ReactNode }) {
  return (
    <div className="relative min-h-0 flex-1 overflow-hidden p-4" aria-busy>
      {children}
      <div className="mx-auto flex aspect-[210/297] w-full max-w-240 flex-col gap-3 bg-paper px-[12%] pt-[14%] shadow-sm ring-1 ring-foreground/10">
        {LINES.map((width, index) => (
          <Skeleton key={index} className={cn('h-3', index === 0 && 'mb-4 h-5', width)} />
        ))}
      </div>
    </div>
  )
}
