import {
  lmsConnectionListOptions,
  lmsCourseLinkGetOptions,
  lmsProgramBindingGetOptions,
} from '@semestra/api-client/react-query'
import { useQuery } from '@tanstack/react-query'
import type { SettingsSectionProps } from '@/app/extensions'
import { NamespaceForm } from '@/app/settings/NamespaceForm'
import { AsyncBoundary } from '@/components/AsyncBoundary'
import { useProviderName } from '../providers'
import { MATERIALS } from '../queries'
import { HeldMaterials } from './HeldMaterials'
import { MATERIAL_FIELDS, takesMaterials } from './material-fields'

/**
 * Program settings → Files → Course materials (M09 §4.6): how the Program's linked courses take in
 * their materials. A course uses these until it is given its own (`CourseMaterialsSection`). With
 * the sync off, what came in before can be removed.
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

/**
 * Course settings → Files → Course materials: the same for one course of a Program with an LMS
 * connection. They can be chosen before the course is linked: its first sync starts right away.
 */
export function CourseMaterialsSection({ scope }: SettingsSectionProps) {
  const courseId = scope?.kind === 'course' ? scope.courseId : ''
  const programId = scope?.programId ?? ''
  const state = useQuery(lmsCourseLinkGetOptions({ path: { course_id: courseId } }))
  const binding = useQuery(lmsProgramBindingGetOptions({ path: { program_id: programId } }))
  const provider = useProviderName(binding.data?.connection?.provider) ?? 'LMS'
  return (
    <AsyncBoundary query={state}>
      {(data) =>
        takesMaterials(data) ? (
          <div className="space-y-4">
            <NamespaceForm
              namespace={MATERIALS}
              level="course"
              scope={scope}
              fields={MATERIAL_FIELDS}
              params={{ provider }}
            />
            <HeldMaterials scope={{ course_id: courseId }} provider={provider} />
          </div>
        ) : null
      }
    </AsyncBoundary>
  )
}
