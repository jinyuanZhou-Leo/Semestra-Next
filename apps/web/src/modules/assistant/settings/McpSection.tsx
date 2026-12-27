import { agentPreferenceGetOptions } from '@semestra/api-client/react-query'
import { useQuery } from '@tanstack/react-query'
import { Check, Copy, ExternalLink } from 'lucide-react'
import { useId } from 'react'
import { SettingRow, SettingsGroup } from '@/app/settings'
import { useCopy } from '@/hooks/use-copy'
import { docsUrl } from '@/lib/docs'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/ui/input-group'
import { Switch } from '@/ui/switch'
import { useMcpUrl } from './mcp-url'
import { useUpdatePreferences } from './shared'

/** The MCP server (M12 §5): its address and the catalog in the docs. */
export function McpSection() {
  const url = useMcpUrl()
  const labelId = useId()
  const { copied, copy } = useCopy()
  const preferences = useQuery(agentPreferenceGetOptions())
  const update = useUpdatePreferences()

  return (
    <>
      <SettingsGroup>
        <SettingRow searchId="endpoint" label={m.assistant_mcp_endpoint()} labelId={labelId}>
          <InputGroup className="w-72">
            <InputGroupInput
              readOnly
              value={url}
              aria-labelledby={labelId}
              onFocus={(e) => e.target.select()}
            />
            <InputGroupAddon align="inline-end">
              <InputGroupButton
                aria-label={copied ? m.common_copied() : m.common_copy()}
                size="icon-xs"
                onClick={() => copy(url)}
              >
                {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
              </InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
        </SettingRow>
        {/* Asking before each call is up to the client; deleting also needs this (M12 §6.2). */}
        <SettingRow searchId="destructive" label={m.assistant_mcp_allow_delete()}>
          {(id) => (
            <Switch
              aria-labelledby={id}
              disabled={!preferences.data}
              checked={preferences.data?.mcp_allow_destructive ?? false}
              onCheckedChange={(checked) => update({ mcp_allow_destructive: checked })}
            />
          )}
        </SettingRow>
        <SettingRow searchId="reference" label={m.assistant_mcp_reference()}>
          <Button
            variant="link"
            nativeButton={false}
            // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- the children label it
            render={<a href={docsUrl('mcp/tools')} target="_blank" rel="noreferrer noopener" />}
          >
            {m.assistant_mcp_reference_open()}
            <ExternalLink aria-hidden />
          </Button>
        </SettingRow>
      </SettingsGroup>
    </>
  )
}
