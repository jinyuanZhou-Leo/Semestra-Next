import { ChevronDown, Link2, Pipette } from 'lucide-react'
import { type CSSProperties, type ReactElement, useState } from 'react'
import { HexColorInput, HexColorPicker } from 'react-colorful'
import { ColorSwatch } from '@/components/ColorSwatch'
import { PALETTE, paletteName, subjectColor } from '@/lib/subject-color'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { InputGroup, InputGroupAddon } from '@/ui/input-group'
import { Popover, PopoverContent, PopoverTrigger } from '@/ui/popover'
import { RadioGroup } from '@/ui/radio-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/tooltip'

const HEX = /^#[0-9a-f]{6}$/i
const INHERIT = 'inherit'
const CUSTOM = 'custom'
const SWATCH = 'size-7 border-foreground/10'
/**
 * A plain hue wheel for "follows something else": the one place a color is not a token, since it
 * stands for no color of its own. It spans the border box and does not repeat, so a picked swatch
 * (padded, clipped to its content) is filled to the edge.
 */
const RAINBOW = {
  backgroundImage:
    'conic-gradient(from 90deg, oklch(0.78 0.15 25), oklch(0.84 0.15 90), oklch(0.8 0.17 145), oklch(0.8 0.12 200), oklch(0.72 0.16 265), oklch(0.74 0.18 330), oklch(0.78 0.15 25))',
  backgroundOrigin: 'border-box',
  backgroundRepeat: 'no-repeat',
} satisfies CSSProperties
/** Black or white, whichever reads on `color` (light swatches get a black check). */
function checkOn(color: string): string {
  return `oklch(from ${color} round(1.18 - l) 0 0)`
}
/** Where the custom color starts when there is none yet. */
const START = '#3b82f6'

/** A palette slot (`subject-1` … `subject-12`) or a custom `#rrggbb`; null follows `inherit`. */
type ColorValue = string

type Props = {
  label: string
  value: ColorValue | null
  onChange: (value: ColorValue | null) => void
  /**
   * The choice of no own color: its name and the CSS color it follows (left out when that differs
   * per item, e.g. each course its own: the swatch is then a rainbow one with the link mark).
   */
  inherit?: { label: string; color?: string }
}

/** A swatch whose meaning needs words (follow, custom) gets them in a tooltip. */
function Named({ name, children }: { name: string; children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent>{name}</TooltipContent>
    </Tooltip>
  )
}

/**
 * The app's one color picker (M00 §4.6): the 12 palette colors as animated swatches, then a custom
 * color (saturation, hue and a hex field in a popover). With `inherit`, "no own color" comes
 * first: a swatch in the color it follows, marked with a link.
 */
export function ColorPicker({ label, value, onChange, inherit }: Props) {
  const hex = value && HEX.test(value) ? value : null
  const selected = value == null ? (inherit ? INHERIT : null) : hex ? CUSTOM : value
  return (
    <RadioGroup
      aria-label={label}
      className="flex w-auto flex-wrap items-center gap-2"
      value={selected}
      onValueChange={(next) => {
        if (next === INHERIT) onChange(null)
        else if (next !== CUSTOM) onChange(String(next))
      }}
    >
      {inherit ? (
        <Named name={inherit.label}>
          <span className="relative flex">
            <ColorSwatch
              value={INHERIT}
              aria-label={inherit.label}
              // The link mark stays when picked (so it never reads as a palette slot); the ring
              // alone shows the choice.
              className={cn(SWATCH, '*:data-[slot=radio-group-indicator]:hidden')}
              color={inherit.color}
              style={inherit.color ? undefined : RAINBOW}
            />
            <Link2
              aria-hidden
              className="pointer-events-none absolute inset-0 m-auto size-3.5 text-background drop-shadow-sm"
            />
          </span>
        </Named>
      ) : null}
      {PALETTE.map((slot) => (
        <ColorSwatch
          key={slot}
          value={slot}
          aria-label={paletteName(slot)}
          className={SWATCH}
          color={subjectColor(slot)}
          checkColor={checkOn(subjectColor(slot))}
        />
      ))}
      <CustomColor hex={hex} onChange={onChange} />
    </RadioGroup>
  )
}

/**
 * The last swatch: a custom color. Dragging only moves a draft; the color is kept when the
 * pointer is released, a full hex is typed or the panel closes, so a drag saves once. Opening
 * the panel and closing it without touching anything keeps the color as it was.
 */
function CustomColor({ hex, onChange }: { hex: string | null; onChange: (value: string) => void }) {
  // null until the user moves the color: the panel then only shows where it would start.
  const [draft, setDraft] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const shown = draft ?? hex ?? START
  const commit = (next: string | null) => {
    if (next && HEX.test(next) && next.toLowerCase() !== hex?.toLowerCase()) onChange(next)
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) setDraft(null)
        else commit(draft)
        setOpen(next)
      }}
    >
      {/* The radio itself opens the panel: one control, entered once by keyboard and readers. */}
      <span className="relative flex">
        <Named name={hex ? `${m.color_custom()} ${hex.toUpperCase()}` : m.color_custom()}>
          <PopoverTrigger
            render={
              <ColorSwatch
                value={CUSTOM}
                aria-label={m.color_custom()}
                className={cn(SWATCH, !hex && 'border-dashed border-border')}
                color={hex ?? undefined}
                style={hex ? undefined : { backgroundColor: 'transparent' }}
                checkColor={hex ? checkOn(hex) : undefined}
              />
            }
          />
        </Named>
        {hex ? null : (
          <Pipette
            aria-hidden
            className="pointer-events-none absolute inset-0 m-auto size-3.5 text-muted-foreground"
          />
        )}
      </span>
      <PopoverContent side="top" align="end" className="color-picker w-56 gap-3 p-3">
        <div onPointerUp={() => commit(draft)}>
          <HexColorPicker color={shown} onChange={setDraft} />
        </div>
        <InputGroup>
          <InputGroupAddon>
            <span
              aria-hidden
              className="size-4 rounded-full ring-1 ring-foreground/10"
              style={{ backgroundColor: shown }}
            />
          </InputGroupAddon>
          <HexColorInput
            prefixed
            aria-label={m.color_custom()}
            data-slot="input-group-control"
            className="h-full min-w-0 flex-1 bg-transparent px-2 font-mono text-sm uppercase outline-none"
            color={shown}
            onChange={(next) => {
              setDraft(next)
              // The field also accepts `#abc`; only a full color is kept.
              if (HEX.test(next)) commit(next)
            }}
          />
        </InputGroup>
      </PopoverContent>
    </Popover>
  )
}

/**
 * The same picker behind a small button in a table row: a dot in the current color and a chevron,
 * so it reads as something to change without hovering.
 */
export function ColorPickerButton(props: Props) {
  const { label, value, inherit } = props
  const shown = value ? subjectColor(value) : inherit?.color
  return (
    <Popover>
      <Named name={label}>
        <PopoverTrigger
          render={
            <Button
              variant="secondary"
              size="sm"
              aria-label={label}
              className="gap-1.5 rounded-3xl px-2.5"
            />
          }
        >
          <span
            aria-hidden
            className="relative flex size-4 items-center justify-center rounded-full ring-1 ring-foreground/10"
            style={shown ? { backgroundColor: shown } : RAINBOW}
          >
            {value == null && inherit ? (
              <Link2 className="size-2.5 text-background drop-shadow-sm" strokeWidth={3} />
            ) : null}
          </span>
          <ChevronDown aria-hidden className="size-4 text-muted-foreground" />
        </PopoverTrigger>
      </Named>
      <PopoverContent align="start" className="w-[17.5rem] p-3">
        <ColorPicker {...props} />
      </PopoverContent>
    </Popover>
  )
}
