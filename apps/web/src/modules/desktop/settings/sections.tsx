import type { LocalAiState, UpdateState } from '@semestra/desktop-bridge'
import { useQueryClient } from '@tanstack/react-query'
import { ExternalLink, FolderOpen, RotateCw } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { SettingRow, SettingsGroup, SettingsNote } from '@/app/settings/rows'
import { flushUiPrefs } from '@/app/ui-pref'
import { desktopApp } from '@/lib/desktop'
import { formatBytes, formatPercent, formatTimeAgo } from '@/lib/format'
import { flushCompletions } from '@/modules/tasks/completion'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Spinner } from '@/ui/spinner'
import { Switch } from '@/ui/switch'
import { useDesktopState } from '../state'

// What the desktop app does on this computer (M19 §4). The dialog waits for the app's state
// before it shows a group (`prefetch`), so the sections start complete.

export function RunningSection() {
  const state = useDesktopState()
  if (!state) return null
  const { openAtLogin, keepRunning } = state.settings
  return (
    <SettingsGroup>
      <SettingRow searchId="open-at-login" label={m.desktop_open_at_login()}>
        {(labelId) => (
          <Switch
            aria-labelledby={labelId}
            checked={openAtLogin}
            onCheckedChange={(on) => void desktopApp()?.change({ openAtLogin: on })}
          />
        )}
      </SettingRow>
      <SettingRow
        searchId="keep-running"
        label={m.desktop_keep_running()}
        description={m.desktop_keep_running_description()}
      >
        {(labelId) => (
          <Switch
            aria-labelledby={labelId}
            checked={keepRunning}
            onCheckedChange={(on) => void desktopApp()?.change({ keepRunning: on })}
          />
        )}
      </SettingRow>
    </SettingsGroup>
  )
}

/** Starts Semestra again, which applies what was downloaded; what was just changed is saved. */
function RestartButton() {
  const queryClient = useQueryClient()
  const [restarting, setRestarting] = useState(false)
  const restart = async () => {
    setRestarting(true)
    await Promise.allSettled([flushUiPrefs(queryClient), flushCompletions()])
    await desktopApp()?.restart()
  }
  return (
    <Button size="sm" disabled={restarting} onClick={() => void restart()}>
      {restarting ? <Spinner /> : <RotateCw aria-hidden />}
      {m.desktop_restart()}
    </Button>
  )
}

function OutsideLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Button
      size="sm"
      nativeButton={false}
      // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- the children label it
      render={<a href={href} target="_blank" rel="noreferrer noopener" />}
    >
      {children}
      <ExternalLink aria-hidden />
    </Button>
  )
}

function updateText(update: UpdateState): string {
  switch (update.status) {
    case 'none':
      return m.desktop_update_none()
    case 'checking':
      return m.desktop_update_checking()
    case 'downloading':
      return m.desktop_update_downloading({
        version: update.version,
        percent: formatPercent(update.progress, 0),
      })
    case 'ready':
      return m.desktop_update_ready_line({ version: update.version })
    case 'installer':
      return m.desktop_update_installer_line({ version: update.version })
    case 'failed':
      return m.desktop_update_failed()
  }
}

export function UpdateSection() {
  const state = useDesktopState()
  if (!state) return null
  const { update, version, rolledBack, newShell } = state
  const busy = update.status === 'checking' || update.status === 'downloading'
  return (
    <>
      <SettingsGroup>
        <SettingRow
          searchId="version"
          label={m.desktop_version()}
          description={`${version} · ${updateText(update)}`}
        >
          {update.status === 'ready' ? (
            <RestartButton />
          ) : update.status === 'installer' ? (
            <OutsideLink href={update.url}>{m.desktop_get_installer()}</OutsideLink>
          ) : (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void desktopApp()?.checkForUpdate()}
            >
              {busy ? <Spinner /> : null}
              {m.desktop_check_for_update()}
            </Button>
          )}
        </SettingRow>
      </SettingsGroup>
      {rolledBack ? (
        <SettingsNote>{m.desktop_rolled_back({ version: rolledBack })}</SettingsNote>
      ) : null}
      {newShell && update.status !== 'installer' ? (
        <SettingsNote>
          {m.desktop_new_shell()}{' '}
          <a href={newShell.url} target="_blank" rel="noreferrer noopener" className="underline">
            {m.desktop_get_installer()}
          </a>
        </SettingsNote>
      ) : null}
    </>
  )
}

export function BackupsSection() {
  const state = useDesktopState()
  if (!state) return null
  const { folder, isDefault, last, failed } = state.backups
  return (
    <>
      <SettingsGroup>
        <SettingRow
          searchId="folder"
          label={m.desktop_backups_folder()}
          description={<span className="break-all">{folder}</span>}
          note={last ? m.desktop_backups_last({ when: formatTimeAgo(last) }) : undefined}
        >
          <div className="flex gap-2">
            {isDefault ? null : (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void desktopApp()?.resetBackupFolder()}
              >
                {m.desktop_backups_reset()}
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              onClick={() => void desktopApp()?.openFolder('backups')}
            >
              {m.desktop_open()}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void desktopApp()?.chooseBackupFolder()}
            >
              {m.desktop_change()}
            </Button>
          </div>
        </SettingRow>
        <SettingRow searchId="data" label={m.desktop_data_folder()}>
          <Button size="sm" variant="outline" onClick={() => void desktopApp()?.openFolder('data')}>
            <FolderOpen aria-hidden />
            {m.desktop_open()}
          </Button>
        </SettingRow>
      </SettingsGroup>
      {failed ? <SettingsNote>{m.desktop_backups_failed()}</SettingsNote> : null}
    </>
  )
}

function localAiText(state: LocalAiState): string {
  switch (state.status) {
    case 'unavailable':
      return m.desktop_local_ai_unavailable()
    case 'downloading':
      return m.desktop_local_ai_downloading({ percent: formatPercent(state.progress, 0) })
    case 'failed':
      return m.desktop_local_ai_failed()
    case 'ready':
      return m.desktop_local_ai_ready()
    case 'off':
      return state.bytes
        ? m.desktop_local_ai_offer({ size: formatBytes(state.bytes) })
        : m.desktop_local_ai_description()
    case 'on':
      return m.desktop_local_ai_description()
  }
}

export function LocalAiSection() {
  const localAi = useDesktopState()?.localAi
  if (!localAi) return null
  const { status } = localAi
  return (
    <SettingsGroup>
      <SettingRow
        searchId="use"
        label={m.desktop_local_ai_use()}
        description={localAiText(localAi)}
      >
        {(labelId) => (
          <div className="flex items-center gap-3">
            {status === 'ready' ? <RestartButton /> : null}
            {status === 'downloading' ? <Spinner /> : null}
            <Switch
              aria-labelledby={labelId}
              checked={status === 'on' || status === 'ready' || status === 'downloading'}
              disabled={status === 'unavailable' || status === 'downloading'}
              onCheckedChange={(on) => void desktopApp()?.setLocalAi(on)}
            />
          </div>
        )}
      </SettingRow>
    </SettingsGroup>
  )
}
