import { useState } from 'react'
import { useLocale } from '@/app/locale'
import { offsetMinutes, zoneLabel, zoneSearchNames } from '@/lib/zones'
import { m } from '@/paraglide/messages'
import {
  Combobox,
  ComboboxCollection,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxGroup,
  ComboboxInput,
  ComboboxItem,
  ComboboxLabel,
  ComboboxList,
  ComboboxTrigger,
} from '@/ui/combobox'
import { InputGroupAddon, InputGroupButton } from '@/ui/input-group'

/** The browser's time zone, e.g. 'America/Toronto' (the default for a new Program). */
export function detectTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

type Zone = { value: string; label: string; offset: string; search: string }
type ZoneGroup = { value: string; items: Zone[] }

function zones(): string[] {
  try {
    return Intl.supportedValuesOf('timeZone')
  } catch {
    // Older engines: the browser's zone and the current value are still offered.
    return []
  }
}

const regionOf = (tz: string) => (tz.includes('/') ? tz.slice(0, tz.indexOf('/')) : 'Other')

/** "UTC−4", "UTC+5:30". */
function formatOffset(minutes: number): string {
  if (minutes === 0) return 'UTC'
  const abs = Math.abs(minutes)
  const rest = abs % 60
  return `UTC${minutes < 0 ? '−' : '+'}${Math.floor(abs / 60)}${rest ? `:${String(rest).padStart(2, '0')}` : ''}`
}

function toZone(tz: string, locale: string, now = new Date()): Zone {
  const label = zoneLabel(tz, locale)
  return {
    value: tz,
    label,
    offset: formatOffset(offsetMinutes(now, tz)),
    // Both languages and the id are searchable, whichever language the interface is in.
    search: `${tz.toLowerCase()} ${tz.replaceAll('_', ' ').toLowerCase()} ${zoneSearchNames(tz)}`,
  }
}

type ZoneList = { groups: ZoneGroup[]; values: ReadonlySet<string> }

/**
 * Every zone, grouped by region after the browser's own. Each offset takes a formatter of its own
 * (some 420), so this is built once, when the list first opens, and does not depend on the value.
 */
function buildList(locale: string): ZoneList {
  const now = new Date()
  const browser = detectTimezone()
  const all = zones()
  const regions = new Map<string, Zone[]>()
  for (const tz of all) {
    if (tz === browser) continue
    const list = regions.get(regionOf(tz)) ?? []
    list.push(toZone(tz, locale, now))
    regions.set(regionOf(tz), list)
  }
  return {
    groups: [
      { value: m.academics_timezone_browser(), items: [toZone(browser, locale, now)] },
      ...[...regions].map(([value, items]) => ({ value, items })),
    ],
    values: new Set([browser, ...all]),
  }
}

export function TimezoneSelect({
  id,
  value,
  onChange,
  ...aria
}: {
  id?: string
  value: string
  onChange: (value: string) => void
  'aria-labelledby'?: string
  'aria-label'?: string
}) {
  const { locale } = useLocale()
  // Closed, the box only shows the current zone. The list is built on the first open and kept:
  // choosing a zone does not build it again (a new language remounts the app, and this with it).
  const [list, setList] = useState<ZoneList | null>(null)
  const selected = toZone(value, locale)
  // A value this browser does not list (an id from another engine) is still offered, on its own.
  const groups =
    !list || list.values.has(value)
      ? (list?.groups ?? [])
      : [{ value: regionOf(value), items: [selected] }, ...list.groups]
  return (
    <Combobox
      items={groups}
      value={selected}
      onOpenChange={(open) => {
        if (open && !list) setList(buildList(locale))
      }}
      onValueChange={(next) => next && onChange(next.value)}
      itemToStringLabel={(zone) => `${zone.label} (${zone.offset})`}
      isItemEqualToValue={(a, b) => a.value === b.value}
      filter={(zone, query) => zone.search.includes(query.trim().toLowerCase())}
    >
      <ComboboxInput
        id={id}
        className="w-72"
        placeholder={m.academics_timezone_search()}
        // Its own trigger below: the built-in one has no name for screen readers.
        showTrigger={false}
        {...aria}
      >
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            size="icon-xs"
            variant="ghost"
            aria-label={m.academics_program_timezone()}
            render={<ComboboxTrigger />}
            className="data-pressed:bg-transparent"
          />
        </InputGroupAddon>
      </ComboboxInput>
      <ComboboxContent>
        <ComboboxEmpty>{m.academics_timezone_empty()}</ComboboxEmpty>
        <ComboboxList>
          {(group: ZoneGroup) => (
            <ComboboxGroup key={group.value} items={group.items}>
              <ComboboxLabel>{group.value}</ComboboxLabel>
              <ComboboxCollection>
                {(zone: Zone) => (
                  <ComboboxItem key={zone.value} value={zone}>
                    {zone.label}
                    <span className="ml-auto text-xs text-muted-foreground">{zone.offset}</span>
                  </ComboboxItem>
                )}
              </ComboboxCollection>
            </ComboboxGroup>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  )
}
