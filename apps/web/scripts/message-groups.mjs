// The messages code looks up by a computed key, by prefix (`prefix`, or several `prefixes`, less
// the keys starting with one of `except`); see gen-message-groups.mjs.

/** A group's prefixes. */
export function prefixesOf(group) {
  return group.prefixes ?? [group.prefix]
}

/** Whether a message key belongs to a group. */
export function inGroup(group, key) {
  return (
    prefixesOf(group).some((prefix) => key.startsWith(prefix)) &&
    !(group.except ?? []).some((prefix) => key.startsWith(prefix))
  )
}

// The errors the sign-in page can show (signing in, and any request failing), which it bundles.
// Every other error belongs to a signed-in page and loads once signed in (`lib/errors.ts`).
const SIGN_IN_ERRORS = ['error_auth_', 'error_common_', 'error_network', 'error_unknown']

export const GROUPS = [
  { file: 'sign-in-errors', name: 'signInErrorMessages', prefixes: SIGN_IN_ERRORS },
  { file: 'errors', name: 'errorMessages', prefix: 'error_', except: SIGN_IN_ERRORS },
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
