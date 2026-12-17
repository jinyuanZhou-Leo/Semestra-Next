import { useId } from 'react'
import { ACCENTS, type Accent, type ReduceMotion, type Theme } from '@/app/appearance'
import { usePreferences, useSetTheme, useUpdatePreferences } from '@/app/preferences'
import { useTheme } from '@/app/theme'
import { THEME_OPTIONS } from '@/app/theme-options'
import { ColorSwatch } from '@/components/ColorSwatch'
import { AsyncBoundary } from '@/components/AsyncBoundary'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import { Field, FieldContent, FieldLabel, FieldTitle } from '@/ui/field'
import { ChoiceControl, SettingRow, SettingsGroup } from '@/app/settings'
import { RadioGroup, RadioGroupItem } from '@/ui/radio-group'
import { Switch } from '@/ui/switch'

const ACCENT_LABELS: Record<Accent, () => string> = {
  neutral: m.settings_accent_neutral,
  blue: m.settings_accent_blue,
  violet: m.settings_accent_violet,
  green: m.settings_accent_green,
  orange: m.settings_accent_orange,
  rose: m.settings_accent_rose,
  teal: m.settings_accent_teal,
  amber: m.settings_accent_amber,
}

const MOTIONS: readonly { value: ReduceMotion; label: () => string }[] = [
  { value: 'system', label: m.settings_motion_system },
  { value: 'on', label: m.settings_motion_on },
  { value: 'off', label: m.settings_motion_off },
]

const TINT = 'transition-colors duration-300 motion-reduce:transition-none'

/**
 * A miniature app window painted with the theme's own tokens (forced with `.light` / `.dark`),
 * floating over a desktop tinted with the accent. The inner `data-accent` element gives the preview
 * the chosen accent in either theme: the forced theme class alone would fall back to the default
 * blue. Hairline bars and a soft shadow, like a screenshot scaled down, not a drawing of one.
 */
function MiniWindow({
  mode,
  accent,
  className,
}: {
  mode: 'light' | 'dark'
  accent: Accent
  className?: string
}) {
  const line = 'h-[2px] rounded-full bg-foreground/20'
  return (
    <div className={cn(mode, 'absolute inset-0', className)} aria-hidden>
      <div data-accent={accent} className="relative h-full overflow-hidden bg-muted">
        <div
          className={cn(
            'absolute inset-0 bg-linear-to-br from-primary/30 via-primary/8 to-transparent',
            TINT,
          )}
        />
        <div className="absolute top-[16%] -right-[4%] -bottom-[12%] left-[11%] flex overflow-hidden rounded-[5px] bg-background shadow-[0_1px_2px_rgb(0_0_0/0.08),0_4px_12px_rgb(0_0_0/0.12)] ring-1 ring-foreground/10">
          <div className="flex w-[27%] flex-col gap-[5px] border-r border-sidebar-border bg-sidebar px-[5px] pt-[5px]">
            <div className="mb-px flex gap-[2px]">
              <span className="size-[3px] rounded-full bg-foreground/25" />
              <span className="size-[3px] rounded-full bg-foreground/25" />
              <span className="size-[3px] rounded-full bg-foreground/25" />
            </div>
            <div
              className={cn('flex h-[7px] items-center rounded-[2px] bg-primary/15 px-[2px]', TINT)}
            >
              <div className={cn('h-[2px] w-3/5 rounded-full bg-primary', TINT)} />
            </div>
            <div className={cn(line, 'mx-[2px] w-1/2')} />
            <div className={cn(line, 'mx-[2px] w-3/5')} />
            <div className={cn(line, 'mx-[2px] w-2/5')} />
          </div>
          <div className="flex flex-1 flex-col gap-[5px] p-[6px]">
            <div className="h-[3px] w-[36%] rounded-full bg-foreground/70" />
            <div className={cn(line, 'w-[58%]')} />
            <div className="flex flex-col gap-[3px] rounded-[3px] border bg-card p-[4px]">
              <div className={cn(line, 'w-4/5')} />
              <div className={cn(line, 'w-1/2')} />
              <div className="mt-px h-[3px] overflow-hidden rounded-full bg-muted">
                <div className={cn('h-full w-[64%] rounded-full bg-primary', TINT)} />
              </div>
            </div>
            <div className={cn('h-[6px] w-[22px] rounded-full bg-primary', TINT)} />
          </div>
        </div>
      </div>
    </div>
  )
}

/** "Follow system" shows both themes, split along a slanted edge (light on the left). */
function ThemePreview({ theme, accent }: { theme: Theme; accent: Accent }) {
  if (theme === 'system') {
    return (
      <>
        <MiniWindow mode="dark" accent={accent} />
        <MiniWindow
          mode="light"
          accent={accent}
          className="[clip-path:polygon(0_0,60%_0,40%_100%,0_100%)]"
        />
      </>
    )
  }
  return <MiniWindow mode={theme} accent={accent} />
}

export default function AppearanceSettings() {
  return (
    <AsyncBoundary query={usePreferences()}>
      {(prefs) => (
        <AppearanceForm
          theme={prefs.theme}
          accent={prefs.accent}
          motion={prefs.reduce_motion}
          holidays={prefs.holiday_touches}
        />
      )}
    </AsyncBoundary>
  )
}

function AppearanceForm({
  theme,
  accent,
  motion,
  holidays,
}: {
  theme: Theme
  accent: Accent
  motion: ReduceMotion
  holidays: boolean
}) {
  const id = useId()
  const update = useUpdatePreferences()
  const applied = useTheme()
  const setTheme = useSetTheme()

  return (
    <SettingsGroup>
      <SettingRow searchId="theme" label={m.settings_theme_label()} labelId={`${id}-theme`}>
        <RadioGroup
          aria-labelledby={`${id}-theme`}
          value={theme}
          onValueChange={(next) => {
            setTheme(next as Theme)
          }}
          className="grid w-full grid-cols-3 gap-3 sm:w-[28rem]"
        >
          {THEME_OPTIONS.map(({ value: option, label }) => (
            <FieldLabel
              key={option}
              htmlFor={`${id}-theme-${option}`}
              // The preview sits 6px inside the card, so its corners are the card's minus 6px.
              className="transition-colors duration-300 motion-reduce:transition-none *:data-[slot=field]:gap-2 *:data-[slot=field]:p-1.5 has-data-checked:border-primary has-data-checked:bg-transparent"
            >
              <Field>
                <FieldContent className="min-w-0">
                  <span className="relative block aspect-8/5 overflow-hidden rounded-[calc(var(--radius-2xl)-0.375rem)] after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:ring-1 after:ring-foreground/10 after:ring-inset">
                    <ThemePreview theme={option} accent={accent} />
                  </span>
                </FieldContent>
                <div className="flex items-center justify-between gap-2 px-1.5 pb-1">
                  <FieldTitle>{label()}</FieldTitle>
                  <RadioGroupItem value={option} id={`${id}-theme-${option}`} />
                </div>
              </Field>
            </FieldLabel>
          ))}
        </RadioGroup>
      </SettingRow>
      <SettingRow searchId="accent" label={m.settings_accent_label()} labelId={`${id}-accent`}>
        <RadioGroup
          aria-labelledby={`${id}-accent`}
          value={accent}
          onValueChange={(next) => {
            applied.setAccent(next as Accent)
            update({ accent: next as Accent })
          }}
          className="flex w-auto flex-wrap gap-2"
        >
          {ACCENTS.map((option) => (
            <ColorSwatch
              key={option}
              value={option}
              data-accent={option}
              aria-label={ACCENT_LABELS[option]()}
            />
          ))}
        </RadioGroup>
      </SettingRow>
      <SettingRow
        searchId="motion"
        label={m.settings_motion_label()}
        labelId={`${id}-motion`}
        description={m.settings_motion_description()}
      >
        <ChoiceControl
          labelId={`${id}-motion`}
          options={MOTIONS.map((o) => ({ value: o.value, label: o.label() }))}
          value={motion}
          onChange={(value) => {
            applied.setReduceMotion(value)
            update({ reduce_motion: value })
          }}
        />
      </SettingRow>
      <SettingRow
        searchId="holidays"
        label={m.settings_holiday_touches_label()}
        description={m.settings_holiday_touches_description()}
      >
        {(labelId) => (
          <Switch
            aria-labelledby={labelId}
            checked={holidays}
            onCheckedChange={(holiday_touches) => update({ holiday_touches })}
          />
        )}
      </SettingRow>
    </SettingsGroup>
  )
}
