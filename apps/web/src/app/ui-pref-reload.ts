import type { QueryClient } from '@tanstack/react-query'
import { prefetchUiPrefs, storeOf } from './ui-pref'

/**
 * Reads what was prefetched again, for a page that shows only now what was read long before (the
 * desktop app's spare window): other windows may have changed it. Resolves with the answer, and
 * also when it fails: the values stay as they were.
 */
export async function reloadUiPrefs(queryClient: QueryClient): Promise<void> {
  const store = storeOf(queryClient)
  if (store.answered) {
    store.prefetch = null
    void prefetchUiPrefs(queryClient, store.prefetchedPrefixes)
  }
  await store.answer
}
