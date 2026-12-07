import type {
  CategoryTemplate,
  GradingScale,
  ScaleBand,
  ScalePreset,
  ScaleUpdateInputBody,
} from '@semestra/api-client'
import { gradingScaleUpdateMutation } from '@semestra/api-client/react-query'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { type CellContext, createColumnHelper } from '@tanstack/react-table'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { Suspense, createContext, use, useId, useState } from 'react'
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
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import { NewCategoryDialog } from './NewCategoryDialog'
import { Button } from '@/ui/button'
import { Input } from '@/ui/input'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/ui/dropdown-menu'
import { Switch } from '@/ui/switch'
import { ColorPickerButton } from '@/components/ColorPicker'
import { categoryColorValue } from '../display'
import { presetOptions } from '../presets'
import { invalidateGrading, useGradingScale, useScalePresets } from '../queries'
import { forecastOptions } from './forecast-options'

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
    save: async (body) => {
      try {
        await update.mutateAsync({ path: { program_id: scale.program_id }, body })
      } catch (error) {
        toastError(error)
        throw error
      }
      await invalidateGrading(queryClient)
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
      <SettingsGroup>
        <SettingRow
          label={m.grading_year_rule()}
          labelId={attributionId}
          description={m.grading_year_rule_hint()}
        >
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
        <SettingRow
          label={m.grading_default_forecast()}
          labelId={forecastId}
          description={m.grading_default_forecast_hint()}
        >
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
      </SettingsGroup>
      {/* The Program's term-GPA rule ("count courses in progress") is a settings namespace. */}
      <NamespaceForm namespace="grading" level="program" scope={scope} />
      <DefaultCategories
        initial={scale.default_categories}
        onChange={(templates) => queue({ default_categories: templates })}
      />
    </div>
  )
}

/** Whether two tables convert the same, however their numbers were typed. */
const sameTable = (
  a: { bands: readonly ScaleBand[]; max_points: number },
  b: { bands: readonly ScaleBand[]; max_points: number },
): boolean => {
  const key = (t: typeof a) =>
    JSON.stringify([
      t.max_points,
      t.bands
        .toSorted((x, y) => x.min - y.min)
        .map((band) => [band.min, band.max, band.points, band.letter ?? null]),
    ])
  return key(a) === key(b)
}

/** The picker's value when the table matches no preset; shown, never picked. */
const MODIFIED = 'modified'

const ScaleEditDialog = preloadableNamed(() => import('./ScaleEditDialog'), 'ScaleEditDialog')

type BandLine = ScaleBand & { index: number }

const bandColumn = createColumnHelper<typeof settingsTableFeatures, BandLine>()
const bandColumns = bandColumn.columns([
  bandColumn.display({
    id: 'range',
    header: () => m.grading_band_range(),
    cell: ({ row }) => `${row.original.min}–${row.original.max}%`,
  }),
  bandColumn.display({
    id: 'points',
    header: () => m.grading_band_points(),
    cell: ({ row }) => row.original.points,
  }),
  bandColumn.display({
    id: 'letter',
    header: () => m.grading_band_letter(),
    cell: ({ row }) => row.original.letter ?? '',
  }),
])
const BAND_COLUMN_CLASS = { points: 'tabular-nums', range: 'tabular-nums' }

/**
 * The conversion table: a bar showing the ranges, the table itself (read-only; "Edit table" opens
 * it in a dialog that saves as a whole) and the preset it is.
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
    onSuccess: async () => {
      setConfirming(false)
      await invalidateGrading(queryClient)
    },
  })
  const bands = scale.bands.toSorted((a, b) => a.min - b.min)
  // Unknown until the presets load, so the picker never shows a table that is not the one in use.
  const presetId = presets && (presets.find((p) => sameTable(p, scale))?.id ?? MODIFIED)
  const switchingName = presetOptions(switching ? [switching.id] : [])[0]?.label ?? ''
  // Hovering the button has usually loaded the dialog already; it opens once its code is in.
  const edit = async () => {
    await preload(ScaleEditDialog)
    setMounted(true)
    setEditing(true)
  }

  return (
    <SettingsBlock
      title={m.grading_scale()}
      description={m.grading_scale_hint()}
      action={
        <Button
          size="sm"
          variant="outline"
          onPointerEnter={() => void preload(ScaleEditDialog)}
          onFocus={() => void preload(ScaleEditDialog)}
          onClick={() => void edit()}
        >
          <Pencil aria-hidden />
          {m.grading_scale_edit()}
        </Button>
      }
    >
      <div className="flex h-8 overflow-hidden rounded-xl border border-border" aria-hidden>
        {bands.map((b) => {
          // The tint, not the whole band, fades with the points, so the letter keeps its contrast.
          const strength = Math.round(25 + 75 * (b.points / scale.max_points))
          return (
            <div
              key={`${b.min}-${b.max}`}
              title={`${b.min}–${b.max}%`}
              className={cn(
                'flex min-w-0 items-center justify-center border-r border-background text-[11px] font-medium last:border-r-0',
                strength >= 60 ? 'text-primary-foreground' : 'text-foreground',
              )}
              style={{
                flexGrow: Math.max(b.max - b.min + 1, 1),
                backgroundColor: `color-mix(in oklab, var(--primary) ${strength}%, var(--muted))`,
              }}
            >
              {b.letter ?? b.points}
            </div>
          )
        })}
      </div>
      <SettingsTable
        label={m.grading_scale()}
        data={bands.map((band, index) => ({ ...band, index }))}
        columns={bandColumns}
        getRowId={(line) => String(line.index)}
        fill="letter"
        columnClassName={BAND_COLUMN_CLASS}
      />
      <div className="flex justify-end">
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
          selectClassName="w-52"
        />
      </div>
      {mounted ? (
        <Suspense fallback={null}>
          <ScaleEditDialog scale={scale} open={editing} onOpenChange={setEditing} />
        </Suspense>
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
  initial,
  onChange,
}: {
  initial: readonly CategoryTemplate[]
  onChange: (templates: CategoryTemplate[]) => void
}) {
  const [items, setItems] = useState<CategoryTemplate[]>([...initial])
  const [adding, setAdding] = useState(false)
  // A fresh dialog (empty name) each time it opens.
  const [addKey, setAddKey] = useState(0)
  const removing = useDialogTarget<CategoryTemplate>()
  const apply = (next: CategoryTemplate[]) => {
    setItems(next)
    if (next.every((t) => t.name.trim() !== '')) onChange(next)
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
