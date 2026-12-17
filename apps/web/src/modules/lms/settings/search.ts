import type { SettingsSearchRow } from '@/app/extensions'
import { m } from '@/paraglide/messages'
import { MATERIALS } from '../queries'
import { MATERIAL_FIELDS } from './material-fields'

// The rows settings search finds in this module's sections (M11 §5.2); each is the `searchId` of
// the row with the same name in the section. Texts that name the platform (`{provider}`) are left
// out of declared rows; a namespace form's texts get the generic name the sections fall back to.

const PARAMS = { provider: 'LMS' }

export const programLms: readonly SettingsSearchRow[] = [
  // Until the Program has a connection.
  {
    id: 'connection',
    label: m.lms_binding_label,
    description: m.lms_binding_description,
    conditional: true,
  },
]

/** The `lms.materials` form, found from its schema, then what came in before. */
export const materials: readonly SettingsSearchRow[] = [
  { namespace: MATERIALS, fields: MATERIAL_FIELDS, params: PARAMS },
  // Once materials have come in.
  { id: 'held', label: m.lms_materials_held_label, conditional: true },
]

/** While the course is linked (the materials form also shows before it is, to choose ahead). */
export const courseLms: readonly SettingsSearchRow[] = [
  { id: 'sync', label: m.lms_course_sync, conditional: true },
  { id: 'materials', label: m.lms_materials_group, conditional: true },
  { namespace: MATERIALS, fields: MATERIAL_FIELDS, params: PARAMS, conditional: true },
]
