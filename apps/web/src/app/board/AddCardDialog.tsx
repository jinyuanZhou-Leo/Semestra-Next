import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { WheelGesturesPlugin } from 'embla-carousel-wheel-gestures'
import { Plus, Search, SearchX, X } from 'lucide-react'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/ui/input-group'
import { clearOnEscape, clearSearch } from '@/lib/search-input'
import { SEGMENT, SEGMENTED } from '@/lib/segmented'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import {
  Carousel,
  CarouselContent,
  CarouselItem,
  CarouselNext,
  CarouselPrevious,
  type CarouselApi,
} from '@/ui/carousel'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/ui/dialog'
import { Empty, EmptyContent, EmptyHeader, EmptyMedia, EmptyTitle } from '@/ui/empty'
import { ScrollArea } from '@/ui/scroll-area'
import { ToggleGroup, ToggleGroupItem } from '@/ui/toggle-group'
import {
  preload,
  type BoardKind,
  type CardContribution,
  type CardSize,
  type Scope,
} from '../extensions'
import { useModules } from '../registry'
import { useReducedMotion } from '../theme'
import { CardFrame } from './CardFrame'
import { SPANS } from './layout'

/** The board's geometry the preview is drawn at: a typical column width, its row height and gap. */
const COLUMN = 260
const ROW = 160
const GAP = 16
const noop = () => {}

type Box = { width: number; height: number }

/**
 * The card at `size` as it would sit on the board: drawn at board size and scaled down only to
 * fit `fit`, so the sizes keep their proportions. It can't be used. `live` draws the card itself
 * with this page's data; otherwise (a size scrolled out of view, or a card that can't show itself
 * before it is added) it is an empty card with its icon, so only one copy of a card is mounted.
 */
function Preview({
  scope,
  card,
  size,
  fit,
  live,
}: {
  scope: Scope
  card: CardContribution
  size: CardSize
  fit: Box
  live: boolean
}) {
  const [w, h] = SPANS[size]
  const width = w * COLUMN + (w - 1) * GAP
  const height = h * ROW + (h - 1) * GAP
  const scale = Math.max(0, Math.min(1, fit.width / width, fit.height / height))
  return (
    <div
      aria-hidden
      inert
      className="relative shrink-0"
      style={{ width: width * scale, height: height * scale }}
    >
      {/* Rounded like the card and scaled with it, so the shadow follows its corners. */}
      <div
        className="absolute top-0 left-0 origin-top-left rounded-2xl shadow-lg shadow-foreground/10"
        style={{ width, height, transform: `scale(${scale})` }}
      >
        {/* The empty card stays underneath, so the live card fades in over it (never over a
            hole) and a size scrolled away falls back to it without a gap. */}
        <section className="flex h-full flex-col rounded-2xl bg-card text-sm text-card-foreground ring-1 ring-foreground/10">
          <header className="flex h-9 shrink-0 items-center gap-1.5 px-4 pt-3 pb-1">
            <card.icon className="size-4 shrink-0 text-muted-foreground" />
            <h3 className="truncate font-heading font-medium">{card.title()}</h3>
          </header>
          <div className="flex flex-1 items-center justify-center text-muted-foreground/40">
            <card.icon className="size-12" strokeWidth={1.5} />
          </div>
        </section>
        {live && card.preview !== false ? (
          <div className="absolute inset-0 duration-300 animate-in fade-in motion-reduce:animate-none">
            <CardFrame
              scope={scope}
              card={{
                id: `preview:${card.id}`,
                cardId: card.id,
                size,
                x: 0,
                y: 0,
                positions: [],
                settings: {},
              }}
              contribution={card}
              editing={false}
              movable={false}
              selected={false}
              toolbarHidden
              toolbarBelow={false}
              toolbarStart={false}
              onSelect={noop}
              onMove={noop}
              onResize={noop}
              onOpenDialog={noop}
            />
          </div>
        ) : null}
      </div>
    </div>
  )
}

/**
 * The card's sizes side by side, one per slide: swiped or dragged sideways (or picked with the
 * size control) to choose the size it is added at. Starts on `size`.
 */
function SizeCarousel({
  scope,
  card,
  size,
  onSize,
}: {
  scope: Scope
  card: CardContribution
  size: CardSize
  onSize: (size: CardSize) => void
}) {
  const [api, setApi] = useState<CarouselApi>()
  const [plugins] = useState(() => [WheelGesturesPlugin()])
  // Fixed for the carousel's life: Embla re-initialises (and jumps without animating) whenever
  // its options change, so the start can't follow the size chosen afterwards.
  const [opts] = useState(() => ({
    startIndex: Math.max(card.sizes.indexOf(size), 0),
    duration: 22,
  }))
  const [stage, setStage] = useState<Box | null>(null)
  const index = card.sizes.indexOf(size)
  const paged = card.sizes.length > 1
  // Room for the card inside a slide: the stage less the slide's padding (the arrows at the
  // sides and the size pager at the bottom when there is more than one size).
  const fit = stage && {
    width: stage.width - (paged ? 128 : 48),
    height: stage.height - (paged ? 88 : 48),
  }
  const measure = (element: HTMLDivElement | null) => {
    if (!element) return
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setStage({ width: entry.contentRect.width, height: entry.contentRect.height })
    })
    observer.observe(element)
    return () => observer.disconnect()
  }
  // The selected size is drawn live once the carousel is at rest, so mounting the card never
  // lands in the middle of a slide. Any movement (a drag, a wheel swipe, an arrow, the pager)
  // starts with `scroll`; it ends with `settle`, or with `reInit`, which jumps to rest.
  const [moving, setMoving] = useState(false)
  const reduced = useReducedMotion()
  useEffect(() => {
    if (!api) return
    const select = () => {
      const next = card.sizes[api.selectedScrollSnap()]
      if (next) onSize(next)
      // Embla has no reduced-motion option: go straight to the slide instead of sliding.
      if (reduced && !api.internalEngine().dragHandler.pointerDown()) {
        api.scrollTo(api.selectedScrollSnap(), true)
      }
    }
    // A drag released in reduced motion lands on its slide at once too.
    const release = () => {
      if (reduced) api.scrollTo(api.selectedScrollSnap(), true)
    }
    const scroll = () => setMoving(true)
    const rest = () => setMoving(false)
    api.on('select', select)
    api.on('pointerUp', release)
    api.on('scroll', scroll)
    api.on('settle', rest)
    api.on('reInit', rest)
    return () => {
      api.off('select', select)
      api.off('pointerUp', release)
      api.off('scroll', scroll)
      api.off('settle', rest)
      api.off('reInit', rest)
    }
  }, [api, card, onSize, reduced])
  // The card's code and main data start loading as soon as it is picked, so it is ready (or
  // nearly) when the first slide comes to rest.
  const queryClient = useQueryClient()
  const modules = useModules()
  useEffect(() => {
    void preload(card.component)
    card.prefetch?.(scope, queryClient, { modules })
  }, [card, scope, queryClient, modules])
  useEffect(() => {
    if (api && index >= 0 && api.selectedScrollSnap() !== index) api.scrollTo(index)
  }, [api, index])
  return (
    <div ref={measure} className="size-full">
      <Carousel
        setApi={setApi}
        plugins={plugins}
        opts={opts}
        className="h-full cursor-grab select-none duration-200 animate-in fade-in zoom-in-95 active:cursor-grabbing motion-reduce:animate-none *:data-[slot=carousel-content]:h-full *:data-[slot=carousel-content]:mask-x-from-94%"
      >
        <CarouselContent className="ml-0 h-full">
          {card.sizes.map((s) => (
            <CarouselItem
              key={s}
              aria-label={s.toUpperCase()}
              className={cn('flex items-center justify-center p-6', paged && 'px-16 pb-16')}
            >
              {fit ? (
                <Preview
                  scope={scope}
                  card={card}
                  size={s}
                  fit={fit}
                  live={s === size && !moving}
                />
              ) : null}
            </CarouselItem>
          ))}
        </CarouselContent>
        {paged ? (
          <>
            <CarouselPrevious className="left-3 cursor-default shadow-sm disabled:opacity-0" />
            <CarouselNext className="right-3 cursor-default shadow-sm disabled:opacity-0" />
          </>
        ) : null}
      </Carousel>
    </div>
  )
}

/**
 * "Add card" (M10 §5.2), laid out like the widget galleries of macOS and Windows: the cards of
 * installed modules that fit this board, grouped by module, on the left; the chosen card's live
 * preview (swiped sideways through its sizes), description and size on the right, added at the
 * size shown. A card that allows one
 * instance and is already on the board can be looked at but not added. The dialog keeps one
 * height, so searching never resizes it.
 */
export function AddCardDialog({
  kind,
  scope,
  present,
  open,
  onOpenChange,
  onAdd,
}: {
  kind: BoardKind
  scope: Scope
  /** Card ids on the board now. */
  present: ReadonlySet<string>
  open: boolean
  onOpenChange: (open: boolean) => void
  onAdd: (card: CardContribution, size: CardSize) => void
}) {
  const [query, setQuery] = useState('')
  const [chosen, setChosen] = useState<string | null>(null)
  const [sized, setSized] = useState<{ card: string; size: CardSize } | null>(null)
  const needle = query.trim().toLowerCase()
  const groups = useModules()
    .map((module) => ({
      module,
      cards: (module.cards ?? []).filter(
        (card) =>
          card.scopes.includes(kind) &&
          (!needle ||
            card.title().toLowerCase().includes(needle) ||
            card.description?.().toLowerCase().includes(needle) ||
            module.name().toLowerCase().includes(needle)),
      ),
    }))
    .filter((group) => group.cards.length > 0)
  const cards = groups.flatMap((group) => group.cards)
  const taken = (card: CardContribution) => !card.multiple && present.has(card.id)
  // The chosen card while it is listed; otherwise the first one that can be added.
  const card =
    cards.find((c) => c.id === chosen) ?? cards.find((c) => !taken(c)) ?? cards[0] ?? null
  const size = card && sized?.card === card.id ? sized.size : card?.defaultSize

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next)
        if (!next) setQuery('')
      }}
      onOpenChangeComplete={(next) => {
        if (next) return
        setChosen(null)
        setSized(null)
      }}
    >
      <DialogContent className="flex h-[min(36rem,calc(100dvh-2rem))] flex-col gap-4 sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>{m.board_add_card()}</DialogTitle>
        </DialogHeader>
        <div className="flex min-h-0 flex-1 gap-6">
          <div className="flex w-60 shrink-0 flex-col gap-3">
            <InputGroup>
              <InputGroupInput
                type="search"
                aria-label={m.board_add_card_search()}
                placeholder={m.board_add_card_search()}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={clearOnEscape(query, () => setQuery(''))}
              />
              <InputGroupAddon>
                <Search aria-hidden />
              </InputGroupAddon>
              <InputGroupAddon align="inline-end">
                {query ? (
                  <InputGroupButton
                    size="icon-xs"
                    aria-label={m.common_search_clear()}
                    onClick={(event) => clearSearch(event, () => setQuery(''))}
                  >
                    <X aria-hidden />
                  </InputGroupButton>
                ) : null}
              </InputGroupAddon>
            </InputGroup>
            {/* Keyed by the search: a new one starts at the top, and the bar measures the new list. */}
            <ScrollArea key={needle} className="-mx-2 min-h-0 flex-1">
              <div className="space-y-4 px-2 pb-2">
                {groups.map(({ module, cards: listed }) => (
                  <section key={module.id} aria-label={module.name()}>
                    <h3 className="mb-1 px-2 text-xs font-medium text-muted-foreground">
                      {module.name()}
                    </h3>
                    <ul className="space-y-0.5">
                      {listed.map((item) => (
                        <li key={item.id}>
                          <button
                            type="button"
                            aria-pressed={item.id === card?.id}
                            onClick={() => setChosen(item.id)}
                            onDoubleClick={() => {
                              if (!taken(item)) onAdd(item, item.defaultSize)
                            }}
                            className={cn(
                              'flex h-9 w-full items-center gap-2.5 rounded-lg px-2 text-left text-sm outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50',
                              item.id === card?.id && 'bg-muted font-medium',
                            )}
                          >
                            <item.icon
                              aria-hidden
                              className="size-4 shrink-0 text-muted-foreground"
                            />
                            <span
                              className={cn(
                                'min-w-0 flex-1 truncate',
                                taken(item) && 'text-muted-foreground',
                              )}
                            >
                              {item.title()}
                            </span>
                            {taken(item) ? (
                              <span className="shrink-0 text-xs font-normal text-muted-foreground">
                                {m.board_add_card_taken()}
                              </span>
                            ) : null}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </section>
                ))}
              </div>
            </ScrollArea>
          </div>
          {card && size ? (
            <div className="flex min-w-0 flex-1 flex-col gap-4">
              <div className="relative min-h-0 flex-1 overflow-hidden rounded-2xl bg-muted/60">
                <SizeCarousel
                  key={card.id}
                  scope={scope}
                  card={card}
                  size={size}
                  onSize={(next) => setSized({ card: card.id, size: next })}
                />
                {card.sizes.length > 1 ? (
                  <ToggleGroup
                    aria-label={m.board_card_size({ card: card.title() })}
                    size="sm"
                    className={cn(SEGMENTED, 'absolute bottom-4 left-1/2 -translate-x-1/2')}
                    value={[size]}
                    onValueChange={(value) =>
                      value[0] && setSized({ card: card.id, size: value[0] as CardSize })
                    }
                  >
                    {card.sizes.map((s) => (
                      <ToggleGroupItem key={s} value={s} className={SEGMENT}>
                        {s.toUpperCase()}
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                ) : null}
              </div>
              <div className="flex items-center gap-4">
                <div className="min-w-0 flex-1 space-y-0.5">
                  <p className="truncate font-heading font-medium">{card.title()}</p>
                  {card.description ? (
                    <p className="line-clamp-2 text-muted-foreground">{card.description()}</p>
                  ) : null}
                </div>
                <Button size="lg" disabled={taken(card)} onClick={() => onAdd(card, size)}>
                  {taken(card) ? null : <Plus aria-hidden data-icon="inline-start" />}
                  {taken(card) ? m.board_add_card_taken() : m.board_add_card_submit()}
                </Button>
              </div>
            </div>
          ) : (
            <Empty className="rounded-2xl bg-muted/60">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <SearchX />
                </EmptyMedia>
                <EmptyTitle>{m.board_add_card_none()}</EmptyTitle>
              </EmptyHeader>
              <EmptyContent>
                <Button variant="outline" onClick={() => setQuery('')}>
                  {m.common_search_clear()}
                </Button>
              </EmptyContent>
            </Empty>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
