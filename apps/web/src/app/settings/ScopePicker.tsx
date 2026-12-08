import type { ReactElement, RefObject } from 'react'
import { m } from '@/paraglide/messages'
import { Badge } from '@/ui/badge'
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxTrigger,
} from '@/ui/combobox'

export type PickItem = { id: string; label: string; current?: boolean; color?: string }

/**
 * A searchable list of Programs, terms or courses, opened from `trigger` (a sidebar action next to
 * the entry it switches, M11 §5.2).
 */
export function ScopePicker({
  label,
  search,
  empty,
  items,
  value,
  open,
  onOpenChange,
  trigger,
  anchor,
  onPick,
}: {
  label: string
  search: string
  /** Shown instead of the list when there is nothing to pick from at all. */
  empty?: string
  items: PickItem[]
  value?: string
  open?: boolean
  onOpenChange?: (open: boolean) => void
  /** The button that opens the list, e.g. a `SidebarMenuAction`. */
  trigger?: ReactElement
  /** Without `trigger`: the element the list opens under (a row that opens it itself). */
  anchor?: RefObject<HTMLElement | null>
  onPick: (id: string) => void
}) {
  return (
    <Combobox
      items={items}
      value={items.find((item) => item.id === value) ?? null}
      onValueChange={(next) => {
        if (next && next.id !== value) onPick(next.id)
      }}
      itemToStringLabel={(item) => item.label}
      isItemEqualToValue={(a, b) => a.id === b.id}
      open={open}
      onOpenChange={onOpenChange}
    >
      {trigger ? <ComboboxTrigger aria-label={label} render={trigger} /> : null}
      <ComboboxContent align={anchor ? 'start' : 'end'} anchor={anchor} className="w-64">
        <ComboboxInput showTrigger={false} placeholder={search} aria-label={search} />
        <ComboboxEmpty>{empty ?? m.settings_path_no_match()}</ComboboxEmpty>
        <ComboboxList>
          {(item: PickItem) => (
            <ComboboxItem key={item.id} value={item}>
              {item.color ? (
                <span
                  aria-hidden
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: item.color }}
                />
              ) : null}
              <span className="truncate">{item.label}</span>
              {item.current ? (
                <Badge variant="secondary" className="ml-auto">
                  {m.settings_path_current()}
                </Badge>
              ) : null}
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  )
}
