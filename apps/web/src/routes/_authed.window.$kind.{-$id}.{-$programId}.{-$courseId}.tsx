import { createFileRoute, redirect } from '@tanstack/react-router'
import { OwnWindow } from '@/app/host/OwnWindow'
import { desktopApp } from '@/lib/desktop'

/** The pages the desktop app shows in a window of their own (M19 §6); a browser has none. */
export const Route = createFileRoute('/_authed/window/$kind/{-$id}/{-$programId}/{-$courseId}')({
  beforeLoad: () => {
    if (!desktopApp()) throw redirect({ to: '/', replace: true })
  },
  // Imported here, not at the top: the sign-in page loads this file's loader.
  loader: ({ params: { kind } }) =>
    import('@/app/host/OwnWindow').then(({ preloadOwnWindow }) => preloadOwnWindow(kind)),
  component: () => <OwnWindow {...Route.useParams()} />,
})
