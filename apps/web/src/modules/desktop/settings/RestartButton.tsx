import { useQueryClient } from '@tanstack/react-query'
import { RotateCw } from 'lucide-react'
import { useState } from 'react'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Spinner } from '@/ui/spinner'
import { restart } from '../restart'

export function RestartButton() {
  const queryClient = useQueryClient()
  const [restarting, setRestarting] = useState(false)
  return (
    <Button
      size="sm"
      disabled={restarting}
      onClick={() => {
        setRestarting(true)
        void restart(queryClient)
      }}
    >
      {restarting ? <Spinner /> : <RotateCw aria-hidden />}
      {m.desktop_restart()}
    </Button>
  )
}
