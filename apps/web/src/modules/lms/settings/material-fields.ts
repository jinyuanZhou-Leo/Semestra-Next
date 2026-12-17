/**
 * The `lms.materials` form's fields wherever it shows (Program and course LMS settings, settings
 * search): where materials are kept matters only while they come in.
 */
export const MATERIAL_FIELDS = {
  when: {
    store: 'sync',
    announcement_attachments: 'sync',
    entry_folders: 'sync',
    calendar_links: 'sync',
  },
}
