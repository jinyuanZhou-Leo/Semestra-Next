import { useUiPref } from '@/app/ui-pref'
import { TOUR_DONE_KEY } from '@/modules/academics/tour-done'
import { compareVersions, LAST_SEEN_KEY } from './release-notes'

/**
 * Whether what greets the user as the app opens is out of the way: the tour of a new account and
 * "What's new" after an update (`WhatsNew`, which records the version once it is closed, or at
 * once when there is nothing to tell). False until the server has said so.
 */
export function useWelcomed(version: string = SEMESTRA_VERSION): boolean {
  const [tourDone, , tourKnown] = useUiPref<boolean | null>(TOUR_DONE_KEY, null)
  const [seen, , seenKnown] = useUiPref<string>(LAST_SEEN_KEY, '')
  return (
    tourKnown &&
    tourDone !== false &&
    seenKnown &&
    seen !== '' &&
    compareVersions(seen, version) >= 0
  )
}
