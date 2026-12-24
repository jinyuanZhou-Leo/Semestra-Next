import { RotateCw } from 'lucide-react'
import { useState } from 'react'
import { desktopApp } from '@/lib/desktop'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Spinner } from '@/ui/spinner'

export function RestartButton() {
  const [restarting, setRestarting] = useState(false)
  return (
    <Button
      size="sm"
      disabled={restarting}
      onClick={() => {
        setRestarting(true)
        void desktopApp()?.restart()
      }}
    >
      {restarting ? <Spinner /> : <RotateCw aria-hidden />}
      {m.desktop_restart()}
    </Button>
  )
}
