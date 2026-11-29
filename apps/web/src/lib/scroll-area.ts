/**
 * Looks for a shadcn `ScrollArea` inside a rounded, bordered frame: the scrollbar floats clear of
 * the corners (`h-auto` lets the margin shorten the track instead of pushing it past the frame)
 * and its thumb is visible against the frame. Pass it in the `ScrollArea`'s `className`.
 */
export const FRAMED_SCROLLBAR =
  '**:data-[slot=scroll-area-scrollbar]:my-2 **:data-[slot=scroll-area-scrollbar]:h-auto **:data-[slot=scroll-area-thumb]:bg-muted-foreground/40'

/**
 * A `ScrollArea` for the items of a dropdown menu that can grow long: put it inside
 * `DropdownMenuContent` around the items, so the scrollbar sits inside the menu's rounded padding
 * instead of against its edge.
 */
export const MENU_SCROLL = '[&>[data-slot=scroll-area-viewport]]:max-h-72'
