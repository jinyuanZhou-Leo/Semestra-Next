import type { ComponentProps, CSSProperties } from 'react'
import { cn } from '@/lib/utils'
import { RadioGroupItem } from '@/ui/radio-group'

type Props = Omit<ComponentProps<typeof RadioGroupItem>, 'color'> & {
  /** The CSS color of the swatch; leave it out for the accent (the item's own `--primary`). */
  color?: string
  /** The check's color; it must read on `color` in both themes (default: text on the accent). */
  checkColor?: string
}

/**
 * One color choice in a `RadioGroup`: a circle (or whatever `className` rounds it to) in `color`.
 * Choosing it contracts a ring onto the swatch and draws a check (`.color-swatch` in theme.css).
 * Every color choice goes through it (`components/ColorPicker`, the accent).
 */
export function ColorSwatch({ color, checkColor, className, style, ...props }: Props) {
  const css = {
    ...(color ? { backgroundColor: color, '--swatch-color': color } : null),
    ...(checkColor ? { '--swatch-check': checkColor } : null),
    ...style,
  } as CSSProperties
  return (
    <RadioGroupItem
      {...props}
      className={cn(
        'color-swatch size-8 bg-primary transition-transform duration-300 after:inset-0 hover:scale-105 motion-reduce:transition-none motion-reduce:hover:scale-100 data-checked:bg-clip-content data-checked:p-[3px]',
        className,
      )}
      style={css}
    />
  )
}
