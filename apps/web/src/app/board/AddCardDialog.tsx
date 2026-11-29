import { useState } from 'react'
import { SearchX, X } from 'lucide-react'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/ui/input-group'
import { clearOnEscape, clearSearch } from '@/lib/search-input'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/ui/dialog'
import { Empty, EmptyContent, EmptyHeader, EmptyMedia, EmptyTitle } from '@/ui/empty'
import { ScrollArea } from '@/ui/scroll-area'
import { Item, ItemContent, ItemDescription, ItemMedia, ItemTitle } from '@/ui/item'
import type { BoardKind, CardContribution } from '../extensions'
import { useModules } from '../registry'
import { SPANS } from './layout'

/** One board cell in the size pictures, in px; cells are 2px apart like the board's gap. */
const CELL = 12

/**
 * The sizes a card comes in, each drawn as its shape on the board with the letter the board's size
 * control uses beneath it. The size the card is added at is drawn in the accent colour.
 */
function Sizes({ card }: { card: CardContribution }) {
  return (
    <span aria-hidden className="flex shrink-0 items-end gap-3">
      {card.sizes.map((size) => {
        const [w, h] = SPANS[size]
        return (
          <span key={size} className="flex flex-col items-center gap-1">
            <span
              className={cn(
                'rounded-[3px]',
                size === card.defaultSize ? 'bg-primary' : 'bg-muted-foreground/30',
              )}
              style={{ width: w * CELL + (w - 1) * 2, height: h * CELL + (h - 1) * 2 }}
            />
            <span className="text-[10px] leading-none font-medium text-muted-foreground">
              {size.toUpperCase()}
            </span>
          </span>
        )
      })}
    </span>
  )
}

function CardRow({
  card,
  taken,
  onAdd,
}: {
  card: CardContribution
  taken: boolean
  onAdd: (card: CardContribution) => void
}) {
  return (
    <Item
      variant="outline"
      className="h-full flex-nowrap items-center hover:bg-muted aria-disabled:cursor-default aria-disabled:hover:bg-transparent"
      render={
        <button
          type="button"
          aria-disabled={taken || undefined}
          aria-label={card.title()}
          onClick={() => {
            if (!taken) onAdd(card)
          }}
        />
      }
    >
      <ItemMedia variant="icon" className={cn('self-center', taken && 'opacity-50')}>
        <card.icon aria-hidden />
      </ItemMedia>
      <ItemContent className={cn('min-w-0', taken && 'opacity-50')}>
        <ItemTitle className="w-full truncate">{card.title()}</ItemTitle>
        <ItemDescription className="line-clamp-2">
          {taken ? m.board_add_card_taken() : card.description?.()}
        </ItemDescription>
      </ItemContent>
      <span className={cn(taken && 'opacity-50')}>
        <Sizes card={card} />
      </span>
    </Item>
  )
}

/**
 * "Add card" (M10 §5.2): the cards of installed modules that fit this board, grouped by module.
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
          {groups.length === 0 ? (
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
            <div className="space-y-5 pt-1 pb-4">
              {groups.map(({ module, cards }) => (
                <section key={module.id} aria-label={module.name()}>
                  <h3 className="mb-2 text-xs font-medium text-muted-foreground">
                    {module.name()}
                  </h3>
                  <ul className="grid gap-2 sm:grid-cols-2">
                    {cards.map((card) => (
                      <li key={card.id}>
                        <CardRow
                          card={card}
                          taken={!card.multiple && present.has(card.id)}
                          onAdd={onAdd}
                        />
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </ScrollArea>
      </DialogContent>
    </Dialog>
  )
}
