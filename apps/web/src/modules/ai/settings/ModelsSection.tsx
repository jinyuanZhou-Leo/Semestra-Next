import type { Assignment } from '@semestra/api-client'
import {
  aiAssignmentGetOptions,
  aiProviderListModelsOptions,
  aiProviderListOptions,
  filesOutdatedCountOptions,
  filesOutdatedRereadMutation,
} from '@semestra/api-client/react-query'
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { useLocation } from '@tanstack/react-router'
import { ChevronRight } from 'lucide-react'
import { type ReactElement, useState } from 'react'
import { preload } from '@/app/extensions'
import { SettingRow, SettingsGroup } from '@/app/settings'
import { AsyncBoundary } from '@/components/AsyncBoundary'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { OnDemand } from '@/components/OnDemand'
import type { AiPurpose } from '@/hooks/use-ai-status'
import { useDialogTarget } from '@/lib/dialog-target'
import { toastError } from '@/lib/errors'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/ui/collapsible'
import { EVERYDAY_PURPOSES } from '../labels'
import { useLocalModels } from '../queries'
import { OutputLimitsDialog } from './on-demand'
import { type ModelLists, PurposeRow } from './PurposeRow'

/**
 * Under OCR: PDFs read before handwriting and notes on slides were recognized, which the user
 * can have read again (never in the background: reading may use the model).
 */
function OutdatedPdfsRow({ count, vision }: { count: number; vision: boolean }) {
  const queryClient = useQueryClient()
  const confirm = useDialogTarget<number>()
  const reread = useMutation({
    ...filesOutdatedRereadMutation(),
    onSuccess: () => {
      confirm.close()
      queryClient.setQueryData(filesOutdatedCountOptions().queryKey, { count: 0 })
    },
    onError: toastError,
  })
  return (
    <SettingRow
      label={m.ai_models_outdated_pdfs({ count })}
      description={m.ai_models_outdated_pdfs_hint()}
    >
      <Button variant="outline" size="sm" onClick={() => confirm.show(count)}>
        {m.ai_models_outdated_reread()}
      </Button>
      <ConfirmDialog
        {...confirm.props}
        title={m.ai_models_outdated_reread_title()}
        description={
          vision
            ? m.ai_models_outdated_reread_description_vision({ count: confirm.target ?? 0 })
            : m.ai_models_outdated_reread_description({ count: confirm.target ?? 0 })
        }
        confirmLabel={m.ai_models_outdated_reread()}
        pending={reread.isPending}
        onConfirm={() => reread.mutate({})}
      />
    </SettingRow>
  )
}

/** The last row of "More": opens every task's output limit. */
function OutputLimitsRow({ assignments }: { assignments: readonly Assignment[] }) {
  const [open, setOpen] = useState(false)
  // Mounted at the first opening, then kept for its closing animation.
  const [wanted, setWanted] = useState(false)
  const load = () => void preload(OutputLimitsDialog)
  return (
    <SettingRow
      searchId="max-output"
      label={m.ai_models_max_output()}
      description={m.ai_models_max_output_hint()}
    >
      <Button
        variant="outline"
        size="sm"
        onPointerEnter={load}
        onFocus={load}
        onClick={() => {
          setWanted(true)
          setOpen(true)
        }}
      >
        {m.ai_models_max_output_set()}
      </Button>
      {wanted ? (
        <OnDemand open={open} onFailed={() => setOpen(false)}>
          <OutputLimitsDialog open={open} onOpenChange={setOpen} assignments={assignments} />
        </OnDemand>
      ) : null}
    </SettingRow>
  )
}

/** The tasks most people never change, folded away; a search result in it unfolds it. */
function More({ children }: { children: readonly ReactElement[] }) {
  const hash = useLocation({ select: (location) => location.hash })
  const [open, setOpen] = useState(false)
  const [followed, setFollowed] = useState('')
  if (hash !== followed) {
    setFollowed(hash)
    if (hash.startsWith('ai-models.')) setOpen(true)
  }
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger
        render={
          <Button
            variant="ghost"
            size="sm"
            className="group/trigger -ml-2 justify-start font-normal aria-expanded:bg-transparent"
          />
        }
      >
        <ChevronRight
          aria-hidden
          className="text-muted-foreground transition-transform group-data-panel-open/trigger:rotate-90"
        />
        <span className="font-medium">{m.ai_models_more()}</span>
      </CollapsibleTrigger>
      {/* Kept in the page, so that a search result finds its row. */}
      <CollapsibleContent keepMounted>
        <div className="mt-2">
          <SettingsGroup>{children}</SettingsGroup>
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}

function Purposes({ assignments, stale }: { assignments: readonly Assignment[]; stale: number }) {
  const providers = useQuery(aiProviderListOptions())
  const status = useLocalModels()
  const enabled = (providers.data?.items ?? []).filter((p) => p.enabled)
  // Shared by every task's box; the server caches each provider's list.
  const results = useQueries({
    queries: enabled.map((p) => ({
      ...aiProviderListModelsOptions({ path: { id: p.id } }),
      retry: false,
    })),
  })
  const lists: ModelLists = new Map(
    enabled.flatMap((p, i) => (results[i] ? [[p.id, results[i]] as const] : [])),
  )
  // Beside the everyday tasks, what was set by hand (or has something to do) when the section
  // opened: a row does not move away while it is being changed.
  const [upFront] = useState(
    () =>
      new Set(
        assignments
          .filter(
            ({ purpose, model }) =>
              EVERYDAY_PURPOSES.has(purpose as AiPurpose) ||
              model !== null ||
              (purpose === 'ocr' && stale > 0),
          )
          .map(({ purpose }) => purpose),
      ),
  )
  const statusOf = (purpose: string) => status.data?.items.find((s) => s.purpose === purpose)
  const reading = statusOf('extraction')
  const vision = statusOf('vision')
  const sameAsReading =
    vision?.available === true &&
    vision.provider_id === reading?.provider_id &&
    vision.model === reading.model

  const rows = (shown: readonly Assignment[]) =>
    shown.flatMap((assignment) => {
      const purposeStatus = statusOf(assignment.purpose)
      const row = (
        <PurposeRow
          key={assignment.purpose}
          assignment={assignment}
          providers={providers.data?.items ?? []}
          lists={lists}
          status={purposeStatus}
          local={status.data?.local?.find((entry) => entry.purpose === assignment.purpose) ?? null}
          sameAsReading={assignment.purpose === 'vision' && sameAsReading}
        />
      )
      // Only when something can read them: reading again without OCR recognizes nothing.
      return assignment.purpose === 'ocr' && stale > 0 && purposeStatus?.available
        ? [
            row,
            <OutdatedPdfsRow
              key="outdated"
              count={stale}
              vision={purposeStatus.source !== 'local'}
            />,
          ]
        : [row]
    })

  return (
    <div className="space-y-3">
      <SettingsGroup>{rows(assignments.filter((a) => upFront.has(a.purpose)))}</SettingsGroup>
      <More>
        {[
          ...rows(assignments.filter((a) => !upFront.has(a.purpose))),
          <OutputLimitsRow
            key="max-output"
            // Embeddings have no output, and a model that runs here takes no limit.
            assignments={assignments.filter(
              (a) => a.purpose !== 'embedding' && statusOf(a.purpose)?.source !== 'local',
            )}
          />,
        ]}
      </More>
    </div>
  )
}

/** Account settings → AI → models (M06 §7): one searchable box per task, "Auto" first. */
export function ModelsSection() {
  const assignments = useQuery(aiAssignmentGetOptions())
  const providers = useQuery(aiProviderListOptions())
  const outdated = useQuery(filesOutdatedCountOptions())
  const status = useLocalModels()
  // Models Semestra runs itself count: their rows stay visible with no provider.
  const noProviders =
    providers.data?.items.length === 0 &&
    !status.data?.items.some((item) => item.source === 'instance') &&
    !status.data?.local?.length
  // Without a provider there is nothing to choose: the providers section above says what to do.
  if (noProviders) return null

  return (
    <AsyncBoundary query={assignments}>
      {(data) =>
        // Which rows come first depends on it; opening the group has read it already.
        outdated.isPending ? null : (
          <Purposes assignments={data.items} stale={outdated.data?.count ?? 0} />
        )
      }
    </AsyncBoundary>
  )
}
