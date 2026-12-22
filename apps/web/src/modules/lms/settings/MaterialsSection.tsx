import { lmsConnectionListOptions } from '@semestra/api-client/react-query'
import { useQuery } from '@tanstack/react-query'
import type { SettingsSectionProps } from '@/app/extensions'
import { NamespaceForm } from '@/app/settings/NamespaceForm'
import { useProviderName } from '../providers'
import { MATERIALS } from '../queries'
import { HeldMaterials } from './HeldMaterials'
import { MATERIAL_FIELDS } from './material-fields'

/**
 * Program settings → LMS → Course materials (M09 §4.6): how the Program's linked courses take in
 * their materials. A course can set its own in its LMS section, where each choice starts as
 * "Follow Program". With the sync off, what came in before can be removed.
 */
export function MaterialsSection({ scope }: SettingsSectionProps) {
  const connections = useQuery(lmsConnectionListOptions()).data?.items ?? []
  const kinds = [...new Set(connections.map((c) => c.provider))]
  // The platform's name when all connections are of one; "LMS" otherwise.
  const provider = useProviderName(kinds.length === 1 ? kinds[0] : null) ?? 'LMS'
  return (
    <div className="space-y-4">
      <NamespaceForm
        namespace={MATERIALS}
        level="program"
        scope={scope}
        fields={MATERIAL_FIELDS}
        params={{ provider }}
      />
      {scope ? <HeldMaterials scope={{ program_id: scope.programId }} provider={provider} /> : null}
    </div>
  )
}
