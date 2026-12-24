import { useNavigate, useSearch } from '@tanstack/react-router'
import { useEffect, useEffectEvent, useState } from 'react'
import type { Message } from '@/app/extensions'
import { useUiPref } from '@/app/ui-pref'
import { useAiStatus } from '@/hooks/use-ai-status'
import { m } from '@/paraglide/messages'
import { TOUR_DONE_KEY } from '../tour-done'
import { Button } from '@/ui/button'
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from '@/ui/popover'

type Step = {
  target: string
  title: Message
  body: Message
  /** Where the card opens: beside the sidebar's entries, below a button of the page. */
  side: 'right' | 'bottom'
}

/**
 * The five places the tour points at (M02 §5.7). Steps whose element is not on the page are
 * skipped (the term switcher needs a term), so the command palette (M10) and assistant (M12)
 * steps appear once those exist. Each target leaves room for the card on its `side`: an area that
 * fills the window (the whole board) would push the card out of it.
 */
const STEPS: readonly Step[] = [
  {
    target: 'sidebar',
    title: m.academics_tour_sidebar_title,
    // Without a term there are no courses to point at yet.
    body: () =>
      findTarget('term')
        ? m.academics_tour_sidebar_body()
        : m.academics_tour_sidebar_body_no_term(),
    side: 'right',
  },
  {
    target: 'term',
    title: m.academics_tour_term_title,
    body: m.academics_tour_term_body,
    side: 'right',
  },
  {
    target: 'board-edit',
    title: m.academics_tour_cards_title,
    body: m.academics_tour_cards_body,
    side: 'bottom',
  },
  {
    target: 'command-palette',
    title: m.academics_tour_command_title,
    body: m.academics_tour_command_body,
    side: 'right',
  },
  {
    target: 'assistant',
    title: m.academics_tour_assistant_title,
    body: m.academics_tour_assistant_body,
    side: 'right',
  },
]

/** Targets a board page always renders; the others belong to modules that may be absent. */
const PAGE_TARGETS = ['sidebar', 'board-edit']
const TARGET_WAIT_MS = 10_000

function findTarget(target: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-tour="${target}"]`)
}

type Box = { top: number; left: number; width: number; height: number }

function useTargetBox(target: string | undefined): Box | null {
  const [box, setBox] = useState<Box | null>(null)
  useEffect(() => {
    if (!target) return
    let frame = 0
    const measure = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const rect = findTarget(target)?.getBoundingClientRect()
        setBox(
          rect ? { top: rect.top, left: rect.left, width: rect.width, height: rect.height } : null,
        )
      })
    }
    measure()
    // Scrolling any container moves the target too.
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', measure, true)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('resize', measure)
      window.removeEventListener('scroll', measure, true)
    }
  }, [target])
  return box
}

function TourStep({
  steps,
  index,
  onMove,
  onDone,
}: {
  steps: readonly Step[]
  index: number
  onMove: (index: number) => void
  onDone: () => void
}) {
  const step = steps[index]
  const box = useTargetBox(step?.target)
  if (!step || !box) return null
  const last = index === steps.length - 1
  // The highlight ring is the popover's anchor, so the card follows it and stays on screen; Esc
  // skips the tour, a click elsewhere does not (the dimmed page is only there to look at).
  return (
    <Popover
      open
      modal
      onOpenChange={(open, details) => {
        if (!open && details.reason !== 'outside-press') onDone()
      }}
    >
      <PopoverTrigger
        nativeButton={false}
        render={
          <div
            aria-hidden
            tabIndex={-1}
            className="pointer-events-none fixed z-50 rounded-2xl ring-2 ring-primary transition-all motion-reduce:transition-none"
            style={{
              top: box.top - 4,
              left: box.left - 4,
              width: box.width + 8,
              height: box.height + 8,
              boxShadow: '0 0 0 9999px color-mix(in oklab, var(--foreground) 35%, transparent)',
            }}
          />
        }
      />
      <PopoverContent side={step.side} align="start" sideOffset={12} className="w-80 gap-2">
        <p className="text-xs text-muted-foreground">
          {m.academics_tour_progress({ current: index + 1, total: steps.length })}
        </p>
        <PopoverHeader>
          <PopoverTitle className="font-heading">{step.title()}</PopoverTitle>
          <PopoverDescription>{step.body()}</PopoverDescription>
        </PopoverHeader>
        <div className="flex gap-2 pt-1">
          {last ? null : (
            <Button variant="ghost" size="sm" onClick={onDone}>
              {m.academics_tour_skip()}
            </Button>
          )}
          {index > 0 ? (
            <Button
              variant="outline"
              size="sm"
              className="ml-auto"
              onClick={() => onMove(index - 1)}
            >
              {m.academics_tour_back()}
            </Button>
          ) : null}
          <Button
            size="sm"
            className={index > 0 ? undefined : 'ml-auto'}
            onClick={last ? onDone : () => onMove(index + 1)}
          >
            {last ? m.academics_tour_done() : m.academics_tour_next()}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}

function withoutTour({ tour: _tour, ...rest }: Record<string, string | undefined>) {
  return rest
}

/**
 * The first-run tour (M02 §5.7), and again from Settings → About. Shows while
 * `onboarding.tour_done` is false; a link can ask for it (`tourHref`), and leaves the URL at once.
 */
export function Tour() {
  const [stored, setDone, loaded] = useUiPref<boolean | null>(TOUR_DONE_KEY, null)
  const navigate = useNavigate()
  const asked = String((useSearch({ strict: false }) as { tour?: unknown }).tour) === 'true'
  const begin = useEffectEvent(() => {
    setDone(false)
    void navigate({ to: '.', search: withoutTour, replace: true })
  })
  useEffect(() => {
    if (asked) begin()
  }, [asked])
  const done = loaded ? stored : null
  // Sem can do nothing until AI is connected (it may have been skipped in onboarding).
  const chat = useAiStatus('chat')
  const [index, setIndex] = useState(0)
  const [steps, setSteps] = useState<readonly Step[] | null>(null)
  useEffect(() => {
    if (done !== false) return
    // Wait for the page under the tour (lazy pages and cards) to render its targets: poll until
    // every step of this module's own page is there, or give up after a while and show the rest.
    const started = Date.now()
    const timer = setInterval(() => {
      const ready = PAGE_TARGETS.every(findTarget)
      if (!ready && Date.now() - started < TARGET_WAIT_MS) return
      clearInterval(timer)
      setSteps(STEPS.filter((step) => findTarget(step.target)))
    }, 200)
    return () => clearInterval(timer)
  }, [done])
  const shown = steps?.filter((step) => step.target !== 'assistant' || chat.available) ?? []
  if (done !== false || shown.length === 0) return null
  return (
    <TourStep
      steps={shown}
      index={index}
      onMove={setIndex}
      onDone={() => {
        setDone(true)
        // Seen again later, it starts over with what that page has.
        setIndex(0)
        setSteps(null)
      }}
    />
  )
}
