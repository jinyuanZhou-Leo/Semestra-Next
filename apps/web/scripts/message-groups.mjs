// The messages code looks up by a computed key, by prefix (`prefix`, or several `prefixes`); see
// gen-message-groups.mjs.

/** A group's prefixes. */
export function prefixesOf(group) {
  return group.prefixes ?? [group.prefix]
}
export const GROUPS = [
  { file: 'errors', name: 'errorMessages', prefix: 'error_' },
  { file: 'settings', name: 'settingsMessages', prefix: 'settings_' },
  { file: 'capabilities', name: 'capabilityMessages', prefix: 'capability_' },
  { file: 'assistant-fields', name: 'assistantFieldMessages', prefix: 'assistant_field_' },
  // The words of a write's confirmation (`agent/shown.py`): Sem's card and, copied into
  // `mcp_texts/labels.json`, the MCP form. A value of a fixed field is worded by the message its
  // own page uses (`shown._WORDS`; a backend test checks it names these prefixes).
  {
    file: 'shown-words',
    name: 'shownWordMessages',
    prefixes: [
      'assistant_value_',
      'imports_type_',
      'schedule_exception_',
      'schedule_recurrence_',
      'tasks_priority_',
      'tasks_repeat_',
      'tasks_view_inbox',
    ],
    mcp: true,
  },
  { file: 'job-steps', name: 'jobStepMessages', prefix: 'job_step_' },
  { file: 'term-usage', name: 'termUsageMessages', prefix: 'term_usage_' },
  {
    file: 'portability-entities',
    name: 'portabilityEntityMessages',
    prefix: 'portability_entity_',
  },
]
