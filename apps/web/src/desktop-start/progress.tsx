/**
 * The desktop app's start page shows the same shadcn `Progress` and `Spinner` as the web app. That
 * page runs before the web app is there (the first start downloads it), so the shell's build
 * compiles this into itself, with `progress.css` (`apps/desktop/build.mjs`). The web app never
 * imports it.
 */
import { createRoot } from 'react-dom/client'
import { Progress } from '../ui/progress'
import { Spinner } from '../ui/spinner'

/** Returns how to show a share done, from 0 to 1, or `null` for no known share. */
export function mountProgress(element: HTMLElement, labelledBy: string) {
  const root = createRoot(element)
  return (share: number | null) =>
    root.render(
      share === null ? (
        <Spinner className="size-5" aria-labelledby={labelledBy} />
      ) : (
        <Progress
          className="w-60 **:data-[slot=progress-track]:h-1"
          value={share * 100}
          aria-labelledby={labelledBy}
        />
      ),
    )
}
