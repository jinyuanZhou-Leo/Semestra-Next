import type { Connection } from '@semestra/api-client'
import {
  lmsConnectionListOptions,
  lmsProgramBindingGetOptions,
  lmsProgramBindingSetMutation,
} from '@semestra/api-client/react-query'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link2 } from 'lucide-react'
import { useState } from 'react'
import { refreshed } from '@/app/refreshed'
import { SettingsBlock, SettingsGroup, SettingsNote } from '@/app/settings'
import { NamespaceForm } from '@/app/settings/NamespaceForm'
import { StepFrame } from '@/modules/academics/onboarding/StepFrame'
import type { OnboardingStepProps } from '@/modules/academics/types'
import { toastError } from '@/lib/errors'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from '@/ui/item'
import { useOfferedProviders, useProviderName, useProviderUis } from '../providers'
import { MATERIALS, programStateTargets, targetsFilter } from '../queries'
import { AddConnectionDialog, ConnectionStatus, LogoTile } from '../settings/ConnectionsSection'
import { MATERIAL_FIELDS } from '../settings/material-fields'

/**
 * Onboarding step "Connect a learning platform" (M09 §7.1), before the first term so its wizard
 * can import the courses: a connection of the user's (one from before, or a new one) becomes the
 * Program's. Once it is, the step shows how course materials will come in, since the first
 * sync starts as soon as the term wizard links the courses (M09 §7.1). Coming back to the step
 * shows the Program's connection, which can be changed until a course is linked through it.
 */
export default function ConnectLmsStep({ programId, nav }: OnboardingStepProps) {
  const queryClient = useQueryClient()
  const uis = useProviderUis()
  const { providers } = useOfferedProviders()
  const connections = useQuery(lmsConnectionListOptions())
  const binding = useQuery(lmsProgramBindingGetOptions({ path: { program_id: programId } }))
  const bind = useMutation({ ...lmsProgramBindingSetMutation(), onError: toastError })
  const [changing, setChanging] = useState(false)
  const [adding, setAdding] = useState<{ kind: string; key: number } | null>(null)
  const provider = useProviderName(binding.data?.connection?.provider ?? null) ?? m.lms_name()

  const choose = async (connection: Connection) => {
    await bind.mutateAsync({
      path: { program_id: programId },
      body: { connection_id: connection.id },
    })
    // The step's next state is the connection it now has.
    await refreshed(queryClient, targetsFilter(programStateTargets(programId)))
    setChanging(false)
  }

  if (!connections.data || !binding.data)
    return <StepFrame nav={nav} reads={[connections, binding]} />
  const current = binding.data.connection
  const bound = changing ? null : current
  const locked = binding.data.link_count > 0
  const unbound = connections.data.items.filter((c) => c.id !== current?.id)
  const logo = (kind: string) => uis.get(kind)?.logo ?? Link2

  return (
    <StepFrame
      nav={changing ? { ...nav, skip: undefined } : nav}
      onBack={changing ? () => setChanging(false) : nav.back}
      done={Boolean(bound)}
    >
      <SettingsGroup>
        {bound ? (
          <Item>
            <ItemMedia>
              <LogoTile logo={logo(bound.provider)} />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>{bound.display_name}</ItemTitle>
            </ItemContent>
            <ItemActions>
              <ConnectionStatus connection={bound} />
              {locked ? null : (
                <Button variant="outline" size="sm" onClick={() => setChanging(true)}>
                  {m.academics_onboarding_change()}
                </Button>
              )}
            </ItemActions>
          </Item>
        ) : (
          [
            ...unbound.map((connection) => (
              <Item key={connection.id}>
                <ItemMedia>
                  <LogoTile logo={logo(connection.provider)} />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{connection.display_name}</ItemTitle>
                </ItemContent>
                <ItemActions>
                  <Button
                    size="sm"
                    disabled={bind.isPending}
                    onClick={() => void choose(connection).catch(() => undefined)}
                  >
                    {m.lms_onboarding_use()}
                  </Button>
                </ItemActions>
              </Item>
            )),
            ...providers.map((ui) => (
              <Item key={ui.kind}>
                <ItemMedia>
                  <LogoTile logo={ui.logo} />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{ui.label()}</ItemTitle>
                  {ui.description ? <ItemDescription>{ui.description()}</ItemDescription> : null}
                </ItemContent>
                <ItemActions>
                  <Button
                    size="sm"
                    variant={unbound.length > 0 ? 'outline' : 'default'}
                    onClick={() => setAdding({ kind: ui.kind, key: Date.now() })}
                  >
                    {m.lms_onboarding_connect()}
                  </Button>
                </ItemActions>
              </Item>
            )),
          ]
        )}
      </SettingsGroup>
      {bound ? (
        <SettingsBlock
          title={m.lms_materials_group()}
          description={m.lms_onboarding_materials_description()}
        >
          <NamespaceForm
            namespace={MATERIALS}
            level="program"
            scope={{ kind: 'program', programId }}
            fields={MATERIAL_FIELDS}
            params={{ provider }}
          />
          <SettingsNote>{m.lms_onboarding_more_settings()}</SettingsNote>
        </SettingsBlock>
      ) : null}
      <AddConnectionDialog
        key={adding?.key}
        open={adding !== null}
        chosen={adding?.kind}
        onClose={() => setAdding(null)}
        onSaved={(connection) => void choose(connection).catch(() => undefined)}
      />
    </StepFrame>
  )
}
