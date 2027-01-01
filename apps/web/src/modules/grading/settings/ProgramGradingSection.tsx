import type {
  CategoryTemplate,
  GradingScale,
  ScaleBand,
  ScalePreset,
  ScaleUpdateInputBody,
} from '@semestra/api-client'
import {
  gradingScaleGetQueryKey,
  gradingScaleUpdateMutation,
} from '@semestra/api-client/react-query'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { type CellContext, createColumnHelper } from '@tanstack/react-table'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { createContext, use, useId, useState } from 'react'
import { type Scope, type SettingsSectionProps, preload, preloadableNamed } from '@/app/extensions'
import {
  ChoiceControl,
  NamespaceForm,
  MoveMenuItems,
  RowMenu,
  SettingRow,
  SettingsBlock,
  SettingsGroup,
  SettingsTable,
  settingsTableFeatures,
  useAutosave,
} from '@/app/settings'
import { AsyncBoundary } from '@/components/AsyncBoundary'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { useDialogTarget } from '@/lib/dialog-target'
import { toastError } from '@/lib/errors'
import { m } from '@/paraglide/messages'
import { NewCategoryDialog } from './NewCategoryDialog'
import { Button } from '@/ui/button'
import { Input } from '@/ui/input'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/ui/dropdown-menu'
import { Switch } from '@/ui/switch'
import { ColorPickerButton } from '@/components/ColorPicker'
import { categoryColorValue } from '../display'
import { presetOf, presetOptions } from '../presets'
import { invalidateGrading, putScale, useGradingScale, useScalePresets } from '../queries'
import { forecastOptions } from './forecast-options'
import { OnDemand } from '@/components/OnDemand'

/** Program "GPA and grades" settings (M03 §5.4): conversion table, year courses, defaults, privacy. */
export function ProgramGradingSection({ scope }: SettingsSectionProps) {
  const programId = scope?.programId ?? ''
  return (
    <AsyncBoundary query={useGradingScale(programId)}>
      {(scale) => <ProgramGrading key={scale.program_id} scale={scale} scope={scope} />}
    </AsyncBoundary>
  )
}

function ProgramGrading({ scale, scope }: { scale: GradingScale; scope?: Scope }) {
  const queryClient = useQueryClient()
  const update = useMutation({ ...gradingScaleUpdateMutation() })
  const { queue } = useAutosave<ScaleUpdateInputBody>({
    cached: gradingScaleGetQueryKey({ path: { program_id: scale.program_id } }),
    save: async (body) => {
      let saved: GradingScale
      try {
        saved = await update.mutateAsync({ path: { program_id: scale.program_id }, body })
      } catch (error) {
        toastError(error)
        throw error
      }
      putScale(queryClient, saved)
      invalidateGrading(queryClient)
    },
  })
  const attributionId = useId()
  const forecastId = useId()
  const hideId = useId()
  const roundId = useId()
  const [attribution, setAttribution] = useState(scale.year_course_attribution)
  const [forecast, setForecast] = useState(scale.default_forecast_model)
  const [hide, setHide] = useState(scale.hide_grades)
  const [round, setRound] = useState(scale.round_before_lookup)
  const forecastItems = forecastOptions()
  const attributionItems = [
    {
      value: 'end_term',
      label: m.grading_year_rule_end_term(),
      hint: m.grading_year_rule_end_term_hint(),
    },
    {
      value: 'split_evenly',
      label: m.grading_year_rule_split(),
      hint: m.grading_year_rule_split_hint(),
    },
  ] as const
  return (
    <div className="space-y-6">
      <ScaleBlock scale={scale} />
      <SettingsBlock searchId="rules" title={m.grading_rules()}>
        <SettingsGroup>
          <SettingRow searchId="year-rule" label={m.grading_year_rule()} labelId={attributionId}>
            <ChoiceControl
              labelId={attributionId}
              options={attributionItems}
              value={attribution}
              onChange={(next) => {
                setAttribution(next)
                queue({ year_course_attribution: next })
              }}
            />
          </SettingRow>
          <SettingRow searchId="forecast" label={m.grading_default_forecast()} labelId={forecastId}>
            <ChoiceControl
              labelId={forecastId}
              options={forecastItems}
              value={forecast}
              onChange={(model) => {
                setForecast(model)
                queue({ default_forecast_model: model })
              }}
            />
          </SettingRow>
          <SettingRow
            searchId="round"
            label={m.grading_round_before_lookup()}
            labelId={roundId}
            description={m.grading_round_before_lookup_hint()}
          >
            <Switch
              aria-labelledby={roundId}
              checked={round}
              onCheckedChange={(on) => {
                setRound(on)
                queue({ round_before_lookup: on })
              }}
            />
          </SettingRow>
          <SettingRow
            searchId="hide-grades"
            label={m.grading_hide_grades()}
            labelId={hideId}
            description={m.grading_hide_grades_hint()}
          >
            <Switch
              aria-labelledby={hideId}
              checked={hide}
              onCheckedChange={(on) => {
                setHide(on)
                queue({ hide_grades: on })
              }}
            />
          </SettingRow>
          {/* The Program's term-GPA rule ("count courses in progress") is a settings namespace. */}
          <NamespaceForm
            namespace="grading"
            level="program"
            scope={scope}
            className="rounded-none border-0"
          />
        </SettingsGroup>
      </SettingsBlock>
      <DefaultCategories
        saved={scale.default_categories}
        onChange={(templates) => queue({ default_categories: templates })}
      />
    </div>
  )
}

/** The picker's value when the table matches no preset; shown, never picked. */
const MODIFIED = 'modified'

const ScaleEditDialog = preloadableNamed(() => import('./ScaleEditDialog'), 'ScaleEditDialog')

/** The tint of a band: the more points, the more of the accent. */
const bandStrength = (band: ScaleBand, max: number) =>
  Math.round(25 + 75 * (max > 0 ? band.points / max : 0))

type BandLine = ScaleBand & { index: number; strength: number }

/** The letter on the band's tint, like the bar the editor shows. */
function BandBadge({ band }: { band: BandLine }) {
  return (
    <span
      className="inline-flex h-6 min-w-9 items-center justify-center rounded-md px-1.5 text-xs font-semibold text-foreground"
      // A light tint keeps the text readable (4.5:1) in both themes; the track carries the strength.
      style={{
        backgroundColor: `color-mix(in oklab, var(--primary) ${Math.round(band.strength * 0.35)}%, var(--muted))`,
      }}
    >
      {band.letter ?? band.points.toFixed(1)}
    </span>
  )
}

/** Where the range sits on 0–100%. */
function RangeTrack({ band }: { band: BandLine }) {
  return (
    <span aria-hidden className="relative block h-1.5 w-full overflow-hidden rounded-full bg-muted">
      <span
        className="absolute inset-y-0 rounded-full"
        style={{
          left: `${band.min}%`,
          width: `${Math.max(band.max - band.min + 1, 1)}%`,
          backgroundColor: `color-mix(in oklab, var(--primary) ${band.strength}%, var(--muted))`,
        }}
      />
    </span>
  )
}

const bandColumn = createColumnHelper<typeof settingsTableFeatures, BandLine>()
const bandColumns = bandColumn.columns([
  bandColumn.display({
    id: 'letter',
    header: () => m.grading_band_letter(),
    cell: ({ row }) => <BandBadge band={row.original} />,
  }),
  bandColumn.display({
    id: 'range',
    header: () => m.grading_band_range(),
    cell: ({ row }) => (
      <span className="flex items-center gap-4">
        <span className="w-20 shrink-0 tabular-nums">{`${row.original.min}–${row.original.max}%`}</span>
        <RangeTrack band={row.original} />
      </span>
    ),
  }),
  bandColumn.display({
    id: 'points',
    header: () => m.grading_band_points(),
    cell: ({ row }) => row.original.points.toFixed(1),
  }),
])
const BAND_COLUMN_CLASS = {
  letter: 'h-10 w-16',
  range: 'h-10 tabular-nums',
  points: 'h-10 w-16 text-right tabular-nums font-medium',
}

/**
 * The conversion table, read-only: the bands best first, each with its grade on its tint, its
 * range and where that range sits on 0–100%. "Edit table" opens it in a dialog that saves as a
 * whole; the preset picker sits beside it.
 */
function ScaleBlock({ scale }: { scale: GradingScale }) {
  const presets = useScalePresets().data?.items
  const [editing, setEditing] = useState(false)
  const [mounted, setMounted] = useState(false)
  const [switching, setSwitching] = useState<ScalePreset | null>(null)
  const [confirming, setConfirming] = useState(false)
  const queryClient = useQueryClient()
  const save = useMutation({
    ...gradingScaleUpdateMutation(),
    onError: toastError,
    onSuccess: (saved) => {
      setConfirming(false)
      putScale(queryClient, saved)
      invalidateGrading(queryClient)
    },
  })
  const bands = scale.bands.toSorted((a, b) => a.min - b.min)
  const lines = bands.toReversed().map((band, index) => ({
    ...band,
    index,
    strength: bandStrength(band, scale.max_points),
  }))
  // Unknown until the presets load, so the picker never shows a table that is not the one in use.
  const presetId = presets && (presetOf(scale, presets) ?? MODIFIED)
  const switchingName = presetOptions(switching ? [switching.id] : [])[0]?.label ?? ''
  // Hovering the button has usually loaded the dialog already; it opens once its code is in.
  const edit = async () => {
    await preload(ScaleEditDialog)
    setMounted(true)
    setEditing(true)
  }

  return (
    <SettingsBlock
      searchId="scale"
      title={m.grading_scale()}
      action={
        <div className="flex items-center gap-2">
          <ChoiceControl
            label={m.grading_preset()}
            options={[
              ...presetOptions(presets?.map((p) => p.id) ?? []),
              ...(presetId === MODIFIED
                ? [
                    {
                      value: MODIFIED,
                      label: m.grading_preset_modified(),
                      hint: m.grading_preset_modified_hint(),
                      disabled: true,
                    },
                  ]
                : []),
            ]}
            value={presetId ?? ''}
            onChange={(id) => {
              // The select can report the value it now shows after the table changes under it.
              if (id === presetId) return
              setSwitching(presets?.find((p) => p.id === id) ?? null)
              setConfirming(true)
            }}
            disabled={!presets || save.isPending}
            selectClassName="w-44"
          />
          <Button
            variant="outline"
            onPointerEnter={() => void preload(ScaleEditDialog)}
            onFocus={() => void preload(ScaleEditDialog)}
            onClick={() => void edit()}
          >
            <Pencil aria-hidden />
            {m.grading_scale_edit()}
          </Button>
        </div>
      }
    >
      <SettingsTable
        label={m.grading_scale()}
        data={lines}
        columns={bandColumns}
        getRowId={(line) => String(line.index)}
        fill="range"
        columnClassName={BAND_COLUMN_CLASS}
      />
      {mounted ? (
        <OnDemand open={editing} onFailed={() => setEditing(false)}>
          <ScaleEditDialog scale={scale} open={editing} onOpenChange={setEditing} />
        </OnDemand>
      ) : null}
      <ConfirmDialog
        open={confirming && switching !== null}
        onOpenChange={setConfirming}
        title={m.grading_preset_switch_title({ name: switchingName })}
        description={m.grading_preset_switch_confirm()}
        confirmLabel={m.grading_preset_switch()}
        pending={save.isPending}
        onConfirm={() => {
          if (!switching) return
          save.mutate({
            path: { program_id: scale.program_id },
            body: { bands: switching.bands, max_points: switching.max_points },
          })
        }}
      />
    </SettingsBlock>
  )
}

type TemplateHandlers = {
  edit: (key: string, patch: Partial<CategoryTemplate>) => void
  onRemove: (template: CategoryTemplate) => void
}

const TemplateContext = createContext<TemplateHandlers | null>(null)

function useTemplateHandlers(): TemplateHandlers {
  const handlers = use(TemplateContext)
  if (!handlers) throw new Error('Template cells render inside the default categories table')
  return handlers
}

type TemplateCellProps = CellContext<typeof settingsTableFeatures, CategoryTemplate>

const templateColumn = createColumnHelper<typeof settingsTableFeatures, CategoryTemplate>()
const templateColumns = templateColumn.columns([
  templateColumn.display({
    id: 'color',
    header: () => m.common_color(),
    cell: function TemplateColorCell({ row }: TemplateCellProps) {
      const { edit } = useTemplateHandlers()
      return (
        <ColorPickerButton
          label={`${m.grading_category_color()}: ${row.original.name}`}
          value={categoryColorValue(row.original.color)}
          onChange={(color) => color && edit(row.original.key, { color })}
        />
      )
    },
  }),
  templateColumn.display({
    id: 'name',
    header: () => m.common_name(),
    cell: function TemplateNameCell({ row }: TemplateCellProps) {
      const { edit } = useTemplateHandlers()
      return (
        <Input
          aria-label={m.grading_category_name()}
          value={row.original.name}
          maxLength={60}
          onChange={(event) => edit(row.original.key, { name: event.target.value })}
          className="h-8 w-full"
        />
      )
    },
  }),
  templateColumn.display({
    id: 'actions',
    header: () => <span className="sr-only">{m.common_actions()}</span>,
    cell: function TemplateActionsCell({ row }: TemplateCellProps) {
      const { onRemove } = useTemplateHandlers()
      return (
        <RowMenu label={m.grading_category_actions({ name: row.original.name })}>
          <MoveMenuItems id={row.original.key} />
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={() => onRemove(row.original)}>
            <Trash2 aria-hidden />
            {m.grading_category_remove()}
          </DropdownMenuItem>
        </RowMenu>
      )
    },
  }),
])

const TEMPLATE_COLUMN_CLASS: Record<string, string> = {
  color: 'w-20',
  actions: 'w-10',
}

/** Categories every new course of the Program starts with. */
function DefaultCategories({
  saved,
  onChange,
}: {
  /** As last saved (or on its way): what the rows start from. */
  saved: readonly CategoryTemplate[]
  onChange: (templates: CategoryTemplate[]) => void
}) {
  const [items, setItems] = useState<CategoryTemplate[]>([...saved])
  const [adding, setAdding] = useState(false)
  // A fresh dialog (empty name) each time it opens.
  const [addKey, setAddKey] = useState(0)
  const removing = useDialogTarget<CategoryTemplate>()
  const apply = (next: CategoryTemplate[]) => {
    setItems(next)
    // A row whose name was emptied keeps its saved one until it has another; the rest is saved.
    onChange(
      next.flatMap((t) => {
        const name = t.name.trim() ? t.name : saved.find((s) => s.key === t.key)?.name
        return name ? [{ ...t, name }] : []
      }),
    )
  }
  const add = (name: string) => {
    const taken = new Set(items.map((t) => t.key))
    const base =
      name
        .toLowerCase()
        .replaceAll(/[^a-z0-9]+/g, '-')
        .replaceAll(/^-+|-+$/g, '') || 'category'
    let key = base.slice(0, 28)
    for (let n = 2; taken.has(key); n += 1) key = `${base.slice(0, 26)}-${n}`
    apply([...items, { key, name, color: 'subject-12' }])
    setAdding(false)
  }
  const handlers: TemplateHandlers = {
    edit: (key, patch) => apply(items.map((t) => (t.key === key ? { ...t, ...patch } : t))),
    onRemove: removing.show,
  }
  return (
    <SettingsBlock
      searchId="categories"
      title={m.grading_default_categories()}
      description={m.grading_default_categories_hint()}
      action={
        <Button
          size="sm"
          onClick={() => {
            setAddKey((k) => k + 1)
            setAdding(true)
          }}
        >
          <Plus aria-hidden />
          {m.grading_category_create()}
        </Button>
      }
    >
      <TemplateContext value={handlers}>
        <SettingsTable
          label={m.grading_default_categories()}
          data={items}
          columns={templateColumns}
          getRowId={(t) => t.key}
          fill="name"
          columnClassName={TEMPLATE_COLUMN_CLASS}
          onReorder={async (keys) =>
            apply(keys.flatMap((key) => items.filter((t) => t.key === key)))
          }
          rowName={(t) => t.name}
        />
      </TemplateContext>
      <NewCategoryDialog key={addKey} open={adding} onOpenChange={setAdding} onSubmit={add} />
      <ConfirmDialog
        {...removing.props}
        title={m.grading_category_remove()}
        description={m.grading_default_category_remove_confirm({
          name: removing.target?.name ?? '',
        })}
        confirmLabel={m.grading_category_remove()}
        onConfirm={() => {
          apply(items.filter((t) => t.key !== removing.target?.key))
          removing.close()
        }}
      />
    </SettingsBlock>
  )
}
