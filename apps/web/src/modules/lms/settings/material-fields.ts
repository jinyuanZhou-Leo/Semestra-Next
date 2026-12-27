import type { CourseLinkState } from '@semestra/api-client'

/**
 * The `lms.materials` form's fields wherever it shows (Program and course file settings,
 * settings search): where materials are kept matters only while they come in.
 */
export const MATERIAL_FIELDS = {
  when: {
    store: 'sync',
    announcement_attachments: 'sync',
    entry_folders: 'sync',
    calendar_links: 'sync',
  },
}

/** Whether a course has materials settings: in a connected Program, unless its sync is off. */
export const takesMaterials = (state: CourseLinkState): boolean =>
  Boolean(state.program_connection_id) && (!state.link || state.link.sync_enabled)
