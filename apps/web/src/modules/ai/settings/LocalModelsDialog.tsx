import type { LocalModels, PurposeStatus } from '@semestra/api-client'
import {
  aiLocalModelDeleteMutation,
  aiLocalModelDownloadMutation,
} from '@semestra/api-client/react-query'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Download, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { SettingRow, SettingsBlock, SettingsGroup } from '@/app/settings'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { JobProgress } from '@/components/JobProgress'
import { useJob } from '@/hooks/use-job'
import { useDialogTarget } from '@/lib/dialog-target'
import { errorMessage, toastError } from '@/lib/errors'
import { formatBytes } from '@/lib/format'
import { useUser } from '@/modules/auth/useAuth'
import { m } from '@/paraglide/messages'
import { Badge } from '@/ui/badge'
import { Button } from '@/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/ui/dialog'
import { ScrollArea } from '@/ui/scroll-area'
import { LOCAL_MODELS, PURPOSE_TITLES } from '../labels'
import { invalidateAi, useLocalModels } from '../queries'

type LocalRow = {
  purpose: LocalModels['purpose']
  model: string
  name: string
  downloaded: boolean
  /** On disk when downloaded, else the download's size. */
  bytes: number
  /** Downloading now, for anyone. */
  downloading: boolean
  /** This user's own download of it, while it runs or after it failed. */
  jobId: string | null
  inUse: boolean
}

function rowsOf(
  entry: LocalModels,
  serving: PurposeStatus | undefined,
  jobs: Record<string, string>,
): LocalRow[] {
  return entry.models.map((model) => {
    const info = LOCAL_MODELS[model]
    const downloaded = entry.downloaded.includes(model)
    const inUse = serving?.source === 'local' && serving.model === model
    return {
      purpose: entry.purpose,
      model,
      name: info?.name() ?? model,
      downloaded,
      bytes: entry.sizes?.[model] ?? info?.bytes ?? 0,
      downloading: entry.downloading.includes(model),
      jobId: downloaded ? null : (jobs[model] ?? (inUse ? entry.download_job : null)),
      inUse,
    }
  })
}

/** Under the model's name: which one it is and its size, or how its download is going. */
function Detail({ row }: { row: LocalRow }) {
  const { job, status } = useJob(row.jobId)
  if (row.jobId && status === 'failed') {
    return (
      <span className="text-destructive">
        {errorMessage({
          error: { code: job?.error_code ?? 'common.internal', params: job?.error_params ?? {} },
        })}
      </span>
    )
  }
  // The same height as the line of text it takes the place of.
  if (row.jobId && status !== 'cancelled') {
    return <JobProgress jobId={row.jobId} variant="compact" className="h-lh" />
  }
  if (row.downloading) return m.ai_models_local_downloading()
  return `${LOCAL_MODELS[row.model]?.product ?? row.model} · ${formatBytes(row.bytes)}`
}

function ModelRow({
  row,
  starting,
  onDownload,
  onDelete,
}: {
  row: LocalRow
  starting: boolean
  onDownload: (row: LocalRow) => void
  onDelete: (row: LocalRow) => void
}) {
  return (
    <SettingRow
      label={
        // As tall as the badge, so the rows are all the same.
        <span className="flex min-h-5 items-center gap-2">
          {row.name}
          {row.inUse ? <Badge variant="secondary">{m.ai_local_models_in_use()}</Badge> : null}
        </span>
      }
      description={<Detail row={row} />}
    >
      {row.downloaded ? (
        <Button
          size="sm"
          variant="destructive"
          aria-label={m.ai_local_models_delete({ model: row.name })}
          onClick={() => onDelete(row)}
        >
          <Trash2 aria-hidden data-icon="inline-start" />
          {m.common_delete()}
        </Button>
      ) : (
        <Button
          size="sm"
          variant="outline"
          aria-label={m.ai_local_models_download({ model: row.name })}
          disabled={row.downloading || starting}
          onClick={() => onDownload(row)}
        >
          <Download aria-hidden data-icon="inline-start" />
          {m.ai_models_local_download()}
        </Button>
      )}
    </SettingRow>
  )
}

function deleteDescription(row: LocalRow | null): string {
  if (!row) return ''
  if (!row.inUse) return m.ai_local_models_delete_desc({ size: formatBytes(row.bytes) })
  return row.purpose === 'ocr'
    ? m.ai_local_models_delete_desc_ocr_in_use()
    : m.ai_local_models_delete_desc_embedding_in_use()
}

/** The models that can run here, to download and delete; on a server, everyone shares them. */
export function LocalModelsDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const queryClient = useQueryClient()
  const { signs_in: shared } = useUser()
  // The downloads started here, by model (the status only names the job of the model in use).
  const [jobs, setJobs] = useState<Record<string, string>>({})
  const status = useLocalModels().data
  const download = useMutation({
    ...aiLocalModelDownloadMutation(),
    onSuccess: ({ job_id: jobId }, { body }) => {
      const { model } = body
      if (jobId && model) setJobs((current) => ({ ...current, [model]: jobId }))
      invalidateAi(queryClient)
    },
    onError: toastError,
  })
  const deleting = useDialogTarget<LocalRow>()
  const remove = useMutation({
    ...aiLocalModelDeleteMutation(),
    onSuccess: (_result, { body }) => {
      deleting.close()
      // A finished download of it is over with the file.
      setJobs((current) =>
        Object.fromEntries(Object.entries(current).filter(([model]) => model !== body.model)),
      )
      invalidateAi(queryClient)
    },
    onError: (error) => {
      deleting.close()
      toastError(error)
    },
  })
  // In the order of the tasks on the page.
  const entries = (['embedding', 'ocr'] as const).flatMap(
    (purpose) => status?.local?.find((entry) => entry.purpose === purpose) ?? [],
  )
  const serving = (purpose: string) => status?.items.find((item) => item.purpose === purpose)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{m.ai_local_models_title()}</DialogTitle>
          <DialogDescription>
            {shared ? m.ai_local_models_about_shared() : m.ai_local_models_about()}
          </DialogDescription>
        </DialogHeader>
        <ScrollArea>
          <div className="space-y-6">
            {entries.map((entry) => (
              <SettingsBlock key={entry.purpose} title={PURPOSE_TITLES[entry.purpose]()}>
                <SettingsGroup>
                  {rowsOf(entry, serving(entry.purpose), jobs).map((row) => (
                    <ModelRow
                      key={row.model}
                      row={row}
                      starting={download.isPending && download.variables.body.model === row.model}
                      onDownload={({ purpose, model }) =>
                        download.mutate({ body: { purpose, model } })
                      }
                      onDelete={deleting.show}
                    />
                  ))}
                </SettingsGroup>
              </SettingsBlock>
            ))}
          </div>
        </ScrollArea>
        <ConfirmDialog
          {...deleting.props}
          title={m.ai_local_models_delete_title({ model: deleting.target?.name ?? '' })}
          description={deleteDescription(deleting.target)}
          confirmLabel={m.common_delete()}
          pending={remove.isPending}
          onConfirm={() =>
            deleting.target &&
            remove.mutate({
              body: { purpose: deleting.target.purpose, model: deleting.target.model },
            })
          }
        />
      </DialogContent>
    </Dialog>
  )
}
