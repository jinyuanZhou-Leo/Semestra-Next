import { useState } from 'react'
import { Check, SearchX, X } from 'lucide-react'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/ui/input-group'
import { clearOnEscape, clearSearch } from '@/lib/search-input'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/ui/dialog'
import { Empty, EmptyContent, EmptyHeader, EmptyMedia, EmptyTitle } from '@/ui/empty'
import { ScrollArea } from '@/ui/scroll-area'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/tooltip'
import type { BoardKind, CardContribution, CardSize } from '../extensions'
import { useModules } from '../registry'
import { SPANS } from './layout'

/** One grid cell of the silhouette, in rem; cells are 0.25rem apart like the board's gap. */
const CELL = 1.75

/** The card's first size as a silhouette on the board's grid, with its icon in the middle. */
function CardShape({ card }: { card: CardContribution }) {
  const [w, h] = SPANS[card.sizes[0] as CardSize]
  return (
    <span
      aria-hidden
      className="flex items-center justify-center rounded-lg bg-background text-muted-foreground shadow-xs ring-1 ring-foreground/10"
      style={{
        width: `${w * CELL + (w - 1) * 0.25}rem`,
        height: `${h * CELL + (h - 1) * 0.25}rem`,
      }}
    >
      <card.icon className="size-4" />
    </span>
  )
}

function CardTile({
  card,
  taken,
  onAdd,
}: {
  card: CardContribution
  taken: boolean
  onAdd: (card: CardContribution) => void
}) {
  const tile = (
    <button
      type="button"
      aria-disabled={taken || undefined}
      aria-label={card.title()}
      onClick={() => {
        if (!taken) onAdd(card)
      }}
      className="group/tile flex w-full flex-col gap-2.5 rounded-2xl p-1.5 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-disabled:cursor-default"
    >
      <span className="relative flex h-20 items-center justify-center rounded-xl bg-muted/70 transition-colors group-hover/tile:bg-muted group-aria-disabled/tile:bg-muted/40 group-aria-disabled/tile:opacity-50">
        <CardShape card={card} />
        {taken ? (
          <span className="absolute top-2 right-2 flex size-5 items-center justify-center rounded-full bg-foreground/70 text-background">
            <Check className="size-3" strokeWidth={3} />
          </span>
        ) : null}
      </span>
      <span className="min-w-0 px-0.5 group-aria-disabled/tile:opacity-50">
        <span className="block truncate font-medium">{card.title()}</span>
        {card.description ? (
          <span className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">
            {card.description()}
          </span>
        ) : null}
      </span>
    </button>
  )
  if (!taken) return tile
  return (
    <Tooltip>
      <TooltipTrigger render={tile} />
      <TooltipContent>{m.board_add_card_taken()}</TooltipContent>
    </Tooltip>
  )
}

/**
 * "Add card" (M10 §5.2): the cards of installed modules that fit this board, in module order.
 * A card that allows one instance and is already on the board is shown but can't be added. The
 * dialog keeps one height, so searching never resizes it.
 */
export function AddCardDialog({
  kind,
  present,
  open,
  onOpenChange,
  onAdd,
}: {
  kind: BoardKind
  /** Card ids on the board now. */
  present: ReadonlySet<string>
  open: boolean
  onOpenChange: (open: boolean) => void
  onAdd: (card: CardContribution) => void
}) {
  const [query, setQuery] = useState('')
  const needle = query.trim().toLowerCase()
  const cards = useModules().flatMap((module) =>
    (module.cards ?? []).filter(
      (card) =>
        card.scopes.includes(kind) &&
        (!needle ||
          card.title().toLowerCase().includes(needle) ||
          card.description?.().toLowerCase().includes(needle) ||
          module.name().toLowerCase().includes(needle)),
    ),
  )

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next)
        if (!next) setQuery('')
      }}
    >
      <DialogContent className="h-[min(40rem,calc(100dvh-2rem))] gap-4 sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{m.board_add_card()}</DialogTitle>
        </DialogHeader>
        <InputGroup>
          <InputGroupInput
            type="search"
            aria-label={m.board_add_card_search()}
            placeholder={m.board_add_card_search()}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={clearOnEscape(query, () => setQuery(''))}
          />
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
        <ScrollArea key={needle}>
          {cards.length === 0 ? (
            <Empty>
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
          ) : (
            <ul className="grid grid-cols-2 gap-x-2 gap-y-3 pt-1 pb-4 sm:grid-cols-3">
              {cards.map((card) => (
                <li key={card.id}>
                  <CardTile
                    card={card}
                    taken={!card.multiple && present.has(card.id)}
                    onAdd={onAdd}
                  />
                </li>
              ))}
            </ul>
          )}
        </ScrollArea>
      </DialogContent>
    </Dialog>
  )
}
