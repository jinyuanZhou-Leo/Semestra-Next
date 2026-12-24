import { useQueryClient } from '@tanstack/react-query'
import { RotateCw } from 'lucide-react'
import { useState } from 'react'
import { flushUiPrefs } from '@/app/ui-pref'
import { desktopApp } from '@/lib/desktop'
import { flushCompletions } from '@/modules/tasks/completion'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Spinner } from '@/ui/spinner'

/** Starts Semestra again, which applies what was downloaded; what was just changed is saved. */
export function RestartButton() {
  const queryClient = useQueryClient()
  const [restarting, setRestarting] = useState(false)
  const restart = async () => {
    setRestarting(true)
    await Promise.allSettled([flushUiPrefs(queryClient), flushCompletions()])
    await desktopApp()?.restart()
  }
  return (
    <Button size="sm" disabled={restarting} onClick={() => void restart()}>
      {restarting ? <Spinner /> : <RotateCw aria-hidden />}
      {m.desktop_restart()}
    </Button>
  )
}
