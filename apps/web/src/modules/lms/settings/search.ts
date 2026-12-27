import {
  lmsConnectionListOptions,
  lmsCourseLinkGetOptions,
  lmsMaterialCountLeftOptions,
  lmsProgramBindingGetOptions,
} from '@semestra/api-client/react-query'
import type { QueryClient } from '@tanstack/react-query'
import type { Scope, SettingsSearchRow } from '@/app/extensions'
import { m } from '@/paraglide/messages'
import { MATERIALS } from '../queries'
import { MATERIAL_FIELDS, takesMaterials } from './material-fields'

// The rows settings search finds in this module's sections (M11 §5.2); each is the `searchId` of
// the row with the same name in the section. Texts that name the platform (`{provider}`) are left
// out of declared rows; a namespace form's texts get the generic name the sections fall back to.

const PARAMS = { provider: 'LMS' }

/** The connections of the account, to choose one from. */
const connections = (queryClient: QueryClient) =>
  queryClient
    .ensureQueryData({ ...lmsConnectionListOptions(), retry: false })
    .then((list) => list.items)

/** There are connections, and the Program uses none of them. */
async function choosing(scope: Scope | undefined, queryClient: QueryClient): Promise<boolean> {
  const [items, binding] = await Promise.all([
    connections(queryClient),
    queryClient.ensureQueryData({
      ...lmsProgramBindingGetOptions({ path: { program_id: scope?.programId ?? '' } }),
      retry: false,
    }),
  ])
  return items.length > 0 && !items.some((connection) => connection.id === binding.connection_id)
}

export const programLms: readonly SettingsSearchRow[] = [
  {
    id: 'connection',
    label: m.lms_course_unbound_title,
    available: choosing,
  },
]

/** The `lms.materials` form, found from its schema, then what came in before. */
export const materials: readonly SettingsSearchRow[] = [
  { namespace: MATERIALS, fields: MATERIAL_FIELDS, params: PARAMS },
  {
    id: 'held',
    label: m.lms_materials_held_label,
    // Materials left from a sync that was turned off.
    available: async (scope, queryClient) => {
      const held = await queryClient.ensureQueryData({
        ...lmsMaterialCountLeftOptions({ query: { program_id: scope?.programId ?? '' } }),
        retry: false,
      })
      return held.local + held.online > 0
    },
  },
]

/** The course's link, in a Program with a connection (undefined: the Program has none). */
async function linkState(scope: Scope | undefined, queryClient: QueryClient) {
  const courseId = scope?.kind === 'course' ? scope.courseId : ''
  const state = await queryClient.ensureQueryData({
    ...lmsCourseLinkGetOptions({ path: { course_id: courseId } }),
    retry: false,
  })
  return state.program_connection_id ? state : undefined
}

export const courseLms: readonly SettingsSearchRow[] = [
  // In a Program without a connection, one of the account's can be chosen here.
  {
    id: 'connection',
    label: m.lms_course_unbound_title,
    available: async (scope, queryClient) =>
      !(await linkState(scope, queryClient)) && (await connections(queryClient)).length > 0,
  },
  // While the course is linked.
  {
    id: 'sync',
    label: m.lms_course_sync,
    available: async (scope, queryClient) => Boolean((await linkState(scope, queryClient))?.link),
  },
]

/** Whether the course's file settings have the materials section (`CourseMaterialsSection`). */
export async function hasCourseMaterials(scope: Scope | undefined, queryClient: QueryClient) {
  const state = await linkState(scope, queryClient)
  return state !== undefined && takesMaterials(state)
}

/** One course's materials: listed with the section, which a course without them leaves out. */
export const courseMaterials: readonly SettingsSearchRow[] = [
  { namespace: MATERIALS, fields: MATERIAL_FIELDS, params: PARAMS },
  {
    id: 'held',
    label: m.lms_materials_held_label,
    available: async (scope, queryClient) => {
      const held = await queryClient.ensureQueryData({
        ...lmsMaterialCountLeftOptions({
          query: { course_id: scope?.kind === 'course' ? scope.courseId : '' },
        }),
        retry: false,
      })
      return held.local + held.online > 0
    },
  },
]
