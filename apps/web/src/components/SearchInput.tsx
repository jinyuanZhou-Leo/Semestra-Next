import { Search, X } from 'lucide-react'
import { clearOnEscape, clearSearch } from '@/lib/search-input'
import { m } from '@/paraglide/messages'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/ui/input-group'

/**
 * A search box: magnifier, a clear button while it has text, and Esc to empty it
 * (stopping there, so a dialog around it stays open).
 */
export function SearchInput({
  value,
  onValueChange,
  label,
  className,
  inputClassName,
  maxLength,
  onFocus,
}: {
  value: string
  onValueChange: (value: string) => void
  /** Placeholder and accessible name. */
  label: string
  /** For the surrounding group, e.g. `PAGE_SEARCH`. */
  className?: string
  inputClassName?: string
  maxLength?: number
  onFocus?: () => void
}) {
  const clear = () => onValueChange('')
  return (
    <InputGroup className={className}>
      <InputGroupInput
        type="search"
        className={inputClassName}
        maxLength={maxLength}
        onFocus={onFocus}
        aria-label={label}
        placeholder={label}
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
        onKeyDown={clearOnEscape(value, clear)}
      />
      <InputGroupAddon>
        <Search aria-hidden />
      </InputGroupAddon>
      <InputGroupAddon align="inline-end">
        {value ? (
          <InputGroupButton
            size="icon-xs"
            aria-label={m.common_search_clear()}
            onClick={(event) => clearSearch(event, clear)}
          >
            <X aria-hidden />
          </InputGroupButton>
        ) : null}
      </InputGroupAddon>
    </InputGroup>
  )
}
