/**
 * How long the app waits on something local (IndexedDB, a cached read, a section's data) before
 * going on without it. One cap for every such wait, so a slow device behaves the same everywhere.
 */
export const LOCAL_WAIT_MS = 1000
