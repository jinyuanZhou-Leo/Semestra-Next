import type { Provider } from '@semestra/api-client'
import { aiProviderListOptions } from '@semestra/api-client/react-query'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { SettingsGroup } from '@/app/settings'
import { StepFrame } from '@/modules/academics/onboarding/StepFrame'
import type { OnboardingStepProps } from '@/modules/academics/types'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Item, ItemActions, ItemContent, ItemMedia, ItemTitle } from '@/ui/item'
import { providerLogo } from '../presets'
import { AddProviderFlow, type FlowHeader, LogoTile } from '../settings/ProviderForm'

/** The step's own heading says what this is; only a chosen service needs a line of its own. */
function ServiceHeader({ title, description, logo }: FlowHeader) {
  if (logo === undefined) return null
  return (
    <div className="flex items-center gap-3">
      <LogoTile logo={logo} />
      <div>
        <p className="font-medium">{title}</p>
        <p className="text-sm text-muted-foreground">{description}</p>
      </div>
    </div>
  )
}

/**
 * Onboarding step "Connect AI" (M06 §7), before the first term so its wizard can read syllabi:
 * the same "Add provider" as in settings; once one is connected (or coming back to the step),
 * the providers, which can be changed for another, and "Continue".
 */
export default function ConnectAiStep({ nav }: OnboardingStepProps) {
  const providers = useQuery(aiProviderListOptions())
  const [replacing, setReplacing] = useState<Provider | null>(null)
  if (!providers.data) return <StepFrame nav={nav} reads={[providers]} />
  const connected = providers.data.items
  if (connected.length > 0 && !replacing) {
    return (
      <StepFrame nav={nav} done>
        <SettingsGroup>
          {connected.map((provider) => (
            <Item key={provider.id}>
              <ItemMedia>
                <LogoTile logo={providerLogo(provider)} />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{provider.display_name}</ItemTitle>
              </ItemContent>
              <ItemActions>
                <Button variant="outline" size="sm" onClick={() => setReplacing(provider)}>
                  {m.academics_onboarding_change()}
                </Button>
              </ItemActions>
            </Item>
          ))}
        </SettingsGroup>
      </StepFrame>
    )
  }
  return (
    <StepFrame
      nav={replacing ? { ...nav, skip: undefined } : nav}
      onBack={replacing ? () => setReplacing(null) : nav.back}
    >
      <div className="flex flex-col gap-4 rounded-2xl border p-4">
        <AddProviderFlow
          replaces={replacing ?? undefined}
          onSaved={nav.next}
          submitLabel={m.academics_onboarding_continue()}
          Header={ServiceHeader}
        />
      </div>
    </StepFrame>
  )
}
