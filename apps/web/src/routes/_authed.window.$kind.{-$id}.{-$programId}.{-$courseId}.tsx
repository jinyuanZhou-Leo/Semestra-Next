import { createFileRoute, redirect } from '@tanstack/react-router'
import { preload, preloadableNamed } from '@/app/extensions'
import { desktopApp } from '@/lib/desktop'

const OwnWindow = preloadableNamed(() => import('@/app/host/OwnWindow'), 'OwnWindow')

/** The pages the desktop app shows in a window of their own (M19 §6); a browser has none. */
export const Route = createFileRoute('/_authed/window/$kind/{-$id}/{-$programId}/{-$courseId}')({
  beforeLoad: () => {
    if (!desktopApp()) throw redirect({ to: '/', replace: true })
  },
  loader: () => preload(OwnWindow),
  component: () => <OwnWindow {...Route.useParams()} />,
})
