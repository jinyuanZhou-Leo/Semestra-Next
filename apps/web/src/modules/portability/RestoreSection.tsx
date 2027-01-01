import type { ImportOut } from '@semestra/api-client'
import {
  portabilityImportDiscardMutation,
  portabilityImportGetOptions,
  portabilityImportGetQueryKey,
  portabilityImportStartMutation,
  portabilityImportUploadMutation,
} from '@semestra/api-client/react-query'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CircleCheck, TriangleAlert } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { SettingRow, SettingsBlock, SettingsGroup, SettingsNote, TextRow } from '@/app/settings'
import { useUiPref } from '@/app/ui-pref'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { FileDropzone } from '@/components/FileDropzone'
import { JobProgress } from '@/components/JobProgress'
import { RetryAlert } from '@/components/RetryAlert'
import { useJob } from '@/hooks/use-job'
import { errorCode, errorMessage, toastError } from '@/lib/errors'
import { formatBytes, formatCount, formatDateTime } from '@/lib/format'
import { portabilityEntityMessages } from '@/lib/message-groups/portability-entities.gen'
import { m } from '@/paraglide/messages'
import { RESTORE_KEY } from './keys'
import { Alert, AlertDescription, AlertTitle } from '@/ui/alert'
import { Button } from '@/ui/button'
import { Checkbox } from '@/ui/checkbox'
import { Field, FieldLabel } from '@/ui/field'
import { Input } from '@/ui/input'
import { Label } from '@/ui/label'
import { Item, ItemContent, ItemDescription, ItemMedia, ItemTitle } from '@/ui/item'
import { Spinner } from '@/ui/spinner'
import { Switch } from '@/ui/switch'
import { ChoiceControl } from '@/app/settings/choice'

/** Said at the password's row, not in a toast. */
const KEYS_ERRORS: ReadonlySet<string> = new Set([
  'portability.wrong_password',
  'portability.credentials_damaged',
])

type Counts = Record<string, Record<string, number>>
const labels = portabilityEntityMessages

/** Named with their own rows, above the rest of what a backup holds. */
const STRUCTURE = new Set(['academics.programs', 'academics.terms', 'academics.courses'])

/** The modules whose data comes first in the line; the rest follow as the backup has them. */
const FIRST = ['academics', 'grading', 'schedule', 'tasks', 'files']
const rank = (module: string) => FIRST.indexOf(module) + 1 || FIRST.length + 1

/**
 * What the counts hold, in one line ("Assessments 28 · Tasks 36"): `portability_entity_<module>_
 * <entity>`; entities without a label are left out.
 */
function summary(counts: Counts, { filesBytes = 0, skip }: SummaryOptions = {}): string {
  const modules = Object.entries(counts).toSorted(([a], [b]) => rank(a) - rank(b))
  const parts = modules.flatMap(([module, entities]) =>
    Object.entries(entities).flatMap(([entity, count]) => {
      const label = labels[`portability_entity_${module}_${entity}`]
      if (!label || count === 0 || skip?.has(`${module}.${entity}`)) return []
      return [m.portability_storage_count({ label: label(), count: formatCount(count) })]
    }),
  )
  if (filesBytes > 0) {
    const size = formatBytes(filesBytes)
    parts.push(m.portability_storage_count({ label: m.portability_entity_files(), count: size }))
  }
  return parts.join(' · ')
}
type SummaryOptions = { filesBytes?: number; skip?: ReadonlySet<string> }

function total(counts: Counts): number {
  return Object.values(counts).reduce(
    (sum, entities) => sum + Object.values(entities).reduce((a, b) => a + b, 0),
    0,
  )
}

/** Restore from a backup (M13 §7): drop the file, check the preview, choose how, import. */
export function RestoreSection() {
  const [uploadId, setUploadId] = useUiPref<string | null>(RESTORE_KEY, null)
  return uploadId ? (
    <UploadedBackup id={uploadId} onDone={() => setUploadId(null)} />
  ) : (
    <BackupDropzone onUploaded={setUploadId} />
  )
}

function BackupDropzone({ onUploaded }: { onUploaded: (id: string) => void }) {
  const upload = useMutation({
    ...portabilityImportUploadMutation(),
    onSuccess: (data) => onUploaded(data.id),
  })
  return (
    <div className="space-y-2">
      <FileDropzone
        title={m.portability_restore_drop()}
        hint={m.portability_restore_drop_desc()}
        accept={{ 'application/zip': ['.zip'], 'application/json': ['.json'] }}
        pending={upload.isPending ? m.portability_restore_uploading() : undefined}
        onFiles={([file]) => {
          if (file) upload.mutate({ body: { file } })
        }}
      />
      {upload.error ? (
        <p role="alert" className="text-sm text-destructive">
          {errorMessage(upload.error)}
        </p>
      ) : null}
    </div>
  )
}

function UploadedBackup({ id, onDone }: { id: string; onDone: () => void }) {
  const backup = useQuery({ ...portabilityImportGetOptions({ path: { id } }), retry: false })
  // Gone (expired or discarded elsewhere): back to the drop zone. A read that failed for another
  // reason says nothing of the backup, which is kept.
  const missing = backup.isError && errorCode(backup.error) === 'common.not_found'
  useEffect(() => {
    if (missing) onDone()
  }, [missing, onDone])
  if (!backup.data) {
    if (backup.isError && !missing) {
      return <RetryAlert error={backup.error} onRetry={() => void backup.refetch()} />
    }
    return (
      <div className="flex justify-center py-6">
        <Spinner />
      </div>
    )
  }
  const data = backup.data
  if (data.status === 'importing' && data.job_id) {
    return <ImportRunning backup={data} jobId={data.job_id} />
  }
  if (data.status === 'imported') return <ImportFinished backup={data} onDone={onDone} />
  return <ImportForm backup={data} onDiscarded={onDone} />
}

function ImportRunning({ backup, jobId }: { backup: ImportOut; jobId: string }) {
  const queryClient = useQueryClient()
  const { status } = useJob(jobId)
  useEffect(() => {
    if (status === 'succeeded') {
      // Everything may have changed: refetch every query.
      void queryClient.invalidateQueries()
    } else if (status === 'failed' || status === 'cancelled') {
      void queryClient.invalidateQueries({
        queryKey: portabilityImportGetQueryKey({ path: { id: backup.id } }),
      })
    }
  }, [status, queryClient, backup.id])
  return (
    <SettingsGroup>
      <Item>
        <ItemContent>
          <ItemTitle>{m.portability_restore_running()}</ItemTitle>
          <JobProgress jobId={jobId} />
        </ItemContent>
      </Item>
    </SettingsGroup>
  )
}

function ImportFinished({ backup, onDone }: { backup: ImportOut; onDone: () => void }) {
  const discard = useMutation({
    ...portabilityImportDiscardMutation(),
    onSettled: onDone,
  })
  const imported = backup.report?.imported ?? {}
  const skipped = total(backup.report?.skipped ?? {})
  return (
    <div className="space-y-4">
      <Alert>
        <CircleCheck aria-hidden />
        <AlertTitle>{m.portability_restore_done()}</AlertTitle>
        <AlertDescription>{summary(imported)}</AlertDescription>
      </Alert>
      {skipped > 0 ? (
        <SettingsNote>
          {m.portability_restore_skipped({ count: formatCount(skipped) })}
        </SettingsNote>
      ) : null}
      <div className="flex justify-end">
        <Button
          disabled={discard.isPending}
          onClick={() => discard.mutate({ path: { id: backup.id } })}
        >
          {m.portability_restore_finish()}
        </Button>
      </div>
    </div>
  )
}

function ImportForm({ backup, onDiscarded }: { backup: ImportOut; onDiscarded: () => void }) {
  const queryClient = useQueryClient()
  const id = useId()
  const preview = backup.preview
  const [selected, setSelected] = useState<ReadonlySet<string>>(
    () => new Set(preview.programs.map((p) => p.id)),
  )
  const [mode, setMode] = useState<'merge' | 'replace'>('merge')
  const [includePreferences, setIncludePreferences] = useState(false)
  const [password, setPassword] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [phrase, setPhrase] = useState('')
  const passwordRef = useRef<HTMLInputElement>(null)
  // The confirmation closed because of the password: the focus goes to its row.
  const passwordRefused = useRef(false)
  const confirm = (open: boolean) => {
    setConfirming(open)
    setPhrase('')
    passwordRefused.current = false
  }
  const start = useMutation({
    ...portabilityImportStartMutation(),
    onError: (error) => {
      // The password's row is under the confirmation.
      if (KEYS_ERRORS.has(errorCode(error))) {
        confirm(false)
        passwordRefused.current = true
        passwordRef.current?.focus()
      } else toastError(error)
    },
    onSuccess: (data) => {
      confirm(false)
      queryClient.setQueryData(portabilityImportGetQueryKey({ path: { id: data.id } }), data)
    },
  })
  const discard = useMutation({
    ...portabilityImportDiscardMutation(),
    onError: toastError,
    onSuccess: onDiscarded,
  })
  const run = (confirmation?: string) =>
    start.mutate({
      path: { id: backup.id },
      body: {
        mode,
        program_ids:
          selected.size === preview.programs.length
            ? null
            : preview.programs.filter((p) => selected.has(p.id)).map((p) => p.id),
        include_preferences: includePreferences,
        ...(password ? { credentials_password: password } : {}),
        confirmation: confirmation ?? null,
      },
    })
  const toggle = (programId: string, checked: boolean) => {
    const next = new Set(selected)
    if (checked) next.add(programId)
    else next.delete(programId)
    setSelected(next)
  }
  const keysError =
    start.error && KEYS_ERRORS.has(errorCode(start.error)) ? errorMessage(start.error) : null
  // With one Program there is nothing to pick: its row only says what the backup holds.
  const choosing = preview.programs.length > 1
  const others = summary(preview.counts, {
    skip: STRUCTURE,
    filesBytes: preview.include_files ? preview.files_bytes : 0,
  })
  const nothingSelected = preview.programs.length > 0 && selected.size === 0
  const phraseMatches = phrase.trim().toLowerCase() === m.portability_replace_phrase().toLowerCase()

  return (
    <div className="space-y-6">
      {backup.status === 'failed' ? (
        <Alert variant="destructive">
          <TriangleAlert aria-hidden />
          <AlertTitle>{m.portability_restore_failed()}</AlertTitle>
          <AlertDescription>
            {errorMessage({ error: { code: backup.error_code ?? 'common.internal', params: {} } })}
          </AlertDescription>
        </Alert>
      ) : null}
      {/* What this backup holds, not a setting: search finds the section. */}
      <SettingsBlock
        searchId={null}
        title={m.portability_restore_contents()}
        description={m.portability_restore_exported_at({
          time: formatDateTime(preview.exported_at),
        })}
      >
        <SettingsGroup>
          {[
            ...preview.programs.map((program) => (
              <Item key={program.id}>
                {choosing ? (
                  <ItemMedia>
                    <Checkbox
                      id={`${id}-${program.id}`}
                      checked={selected.has(program.id)}
                      onCheckedChange={(checked) => toggle(program.id, checked)}
                    />
                  </ItemMedia>
                ) : null}
                <ItemContent className="min-w-0">
                  <ItemTitle className="min-w-0">
                    {choosing ? (
                      <Label htmlFor={`${id}-${program.id}`} className="truncate">
                        {program.name}
                      </Label>
                    ) : (
                      <span className="truncate">{program.name}</span>
                    )}
                  </ItemTitle>
                  <ItemDescription>
                    {m.portability_restore_program_counts({
                      terms: program.term_count,
                      courses: program.course_count,
                    })}
                  </ItemDescription>
                </ItemContent>
              </Item>
            )),
            ...(others
              ? [
                  <Item key="others">
                    <ItemContent>
                      <ItemTitle>{m.portability_restore_others()}</ItemTitle>
                      <ItemDescription className="line-clamp-none">{others}</ItemDescription>
                    </ItemContent>
                  </Item>,
                ]
              : []),
          ]}
        </SettingsGroup>
      </SettingsBlock>
      <SettingsGroup>
        <SettingRow
          searchId="mode"
          label={m.portability_restore_mode()}
          description={
            mode === 'merge'
              ? m.portability_restore_mode_merge_hint()
              : m.portability_restore_mode_replace_hint()
          }
          labelId={`${id}-mode`}
        >
          <ChoiceControl
            labelId={`${id}-mode`}
            value={mode}
            onChange={setMode}
            options={[
              { value: 'merge', label: m.portability_restore_mode_merge() },
              { value: 'replace', label: m.portability_restore_mode_replace() },
            ]}
          />
        </SettingRow>
        <SettingRow
          searchId="preferences"
          label={m.portability_restore_preferences()}
          description={
            preview.include_credentials
              ? m.portability_restore_preferences_desc_keys()
              : m.portability_restore_preferences_desc()
          }
          labelId={`${id}-prefs`}
        >
          <Switch
            aria-labelledby={`${id}-prefs`}
            checked={includePreferences}
            onCheckedChange={setIncludePreferences}
          />
        </SettingRow>
        {preview.include_credentials ? (
          <TextRow
            searchId="keys"
            type="password"
            autoComplete="off"
            maxLength={256}
            inputRef={passwordRef}
            label={m.portability_restore_keys()}
            description={
              includePreferences
                ? m.portability_restore_keys_desc()
                : m.portability_restore_keys_desc_lms()
            }
            placeholder={m.portability_restore_password()}
            value={password}
            onChange={(value) => {
              setPassword(value)
              if (keysError) start.reset()
            }}
            invalid={keysError}
          />
        ) : null}
      </SettingsGroup>
      {preview.quota_exceeded ? (
        <Alert variant="destructive">
          <TriangleAlert aria-hidden />
          <AlertDescription>{m.portability_restore_quota()}</AlertDescription>
        </Alert>
      ) : null}
      {preview.unknown_modules.length > 0 ? (
        <SettingsNote>{m.portability_restore_unknown()}</SettingsNote>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button
          variant="outline"
          disabled={discard.isPending || start.isPending}
          onClick={() => discard.mutate({ path: { id: backup.id } })}
        >
          {m.common_cancel()}
        </Button>
        <Button
          variant={mode === 'replace' ? 'destructive' : 'default'}
          disabled={nothingSelected || start.isPending}
          onClick={() => (mode === 'replace' ? confirm(true) : run())}
        >
          {mode === 'replace'
            ? m.portability_restore_mode_replace_action()
            : m.portability_restore_start()}
        </Button>
      </div>
      <ConfirmDialog
        open={confirming}
        onOpenChange={confirm}
        finalFocus={() => (passwordRefused.current ? passwordRef.current : true)}
        title={m.portability_replace_title()}
        description={m.portability_replace_desc()}
        confirmLabel={m.portability_restore_mode_replace()}
        pending={start.isPending}
        confirmDisabled={!phraseMatches}
        extra={
          <Field>
            <FieldLabel htmlFor={`${id}-phrase`}>
              {m.portability_type_to_confirm({ phrase: m.portability_replace_phrase() })}
            </FieldLabel>
            <Input
              id={`${id}-phrase`}
              autoComplete="off"
              value={phrase}
              onChange={(e) => setPhrase(e.target.value)}
            />
          </Field>
        }
        onConfirm={() => run(phrase)}
      />
    </div>
  )
}
