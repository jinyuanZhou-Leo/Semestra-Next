import type { DesktopConnections } from '@semestra/desktop-bridge'
import { accountProfileGetQueryKey } from '@semestra/api-client/react-query'
import { useQueryClient } from '@tanstack/react-query'
import { type FormEvent, useState } from 'react'
import { ChoiceControl } from '@/app/settings/choice'
import { SettingRow, SettingsGroup, SettingsNote } from '@/app/settings/rows'
import { desktopApp } from '@/lib/desktop'
import { m } from '@/paraglide/messages'
import { FieldError } from '@/ui/field'
import { Input } from '@/ui/input'
import { Switch } from '@/ui/switch'
import { useDesktopState } from '../state'

/** Below are the system's own services; above, ports any program is given for a moment. */
const PORTS = { min: 1024, max: 32767 }

function PortRow({
  connections,
  onChange,
}: {
  connections: DesktopConnections
  onChange: (port: number) => void
}) {
  const { port, portInUse } = connections
  const [text, setText] = useState(String(port))
  const typed = Number(text)
  const valid = Number.isInteger(typed) && typed >= PORTS.min && typed <= PORTS.max
  // Once it is typed: every port on the way there would be opened, too.
  const save = (event?: FormEvent) => {
    event?.preventDefault()
    if (!valid) return setText(String(port))
    // The same one again: the other program may have let go of it.
    if (typed !== port || portInUse) onChange(typed)
  }
  return (
    <SettingRow
      searchId="port"
      label={m.desktop_connections_port()}
      description={m.desktop_connections_port_description()}
      note={
        portInUse ? (
          <FieldError className="text-xs">{m.desktop_connections_port_in_use({ port })}</FieldError>
        ) : undefined
      }
    >
      {(labelId) => (
        <form onSubmit={save}>
          <Input
            inputMode="numeric"
            className="w-24"
            aria-labelledby={labelId}
            aria-invalid={portInUse || !valid ? true : undefined}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onBlur={() => save()}
          />
        </form>
      )}
    </SettingRow>
  )
}

/** Whether AI tools and scripts can connect to this computer's Semestra (M19 §4). */
export function ConnectionsSection() {
  const state = useDesktopState()
  const queryClient = useQueryClient()
  if (!state?.connections) return null
  const { connections, settings } = state
  const change = async (next: Partial<DesktopConnections>) => {
    await desktopApp()?.setConnections?.(next)
    // Where they connect, and whether the sections below are there.
    void queryClient.invalidateQueries({ queryKey: accountProfileGetQueryKey() })
  }
  return (
    <>
      <SettingsGroup>
        {[
          <SettingRow
            key="allow"
            searchId="allow"
            label={m.desktop_connections_allow()}
            description={m.desktop_connections_allow_description()}
          >
            {(labelId) => (
              <Switch
                aria-labelledby={labelId}
                checked={connections.on}
                onCheckedChange={(on) => void change({ on })}
              />
            )}
          </SettingRow>,
          ...(connections.on
            ? [
                <SettingRow key="access" searchId="access" label={m.desktop_connections_access()}>
                  {(labelId) => (
                    <ChoiceControl
                      labelId={labelId}
                      value={connections.access}
                      onChange={(access) => void change({ access })}
                      selectClassName="w-48"
                      options={[
                        {
                          value: 'computer',
                          label: m.desktop_connections_access_computer(),
                          hint: m.desktop_connections_access_computer_hint(),
                        },
                        {
                          value: 'network',
                          label: m.desktop_connections_access_network(),
                          hint: m.desktop_connections_access_network_hint(),
                        },
                      ]}
                    />
                  )}
                </SettingRow>,
                <PortRow
                  key={`port-${connections.port}`}
                  connections={connections}
                  onChange={(port) => void change({ port })}
                />,
              ]
            : []),
        ]}
      </SettingsGroup>
      {connections.on && !settings.keepRunning ? (
        <SettingsNote>{m.desktop_connections_stops()}</SettingsNote>
      ) : null}
    </>
  )
}
