import { MonitorSmartphone } from 'lucide-react'
import { m } from '@/paraglide/messages'
import type { ImportNoticeProps } from '../components/ImportPhoneHost'
import { Button } from '@/ui/button'
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from '@/ui/drawer'

/** What a phone shows for an import's notification (M17 §4.4): review it on a computer. */
export default function ImportNotice({ open, onClose }: ImportNoticeProps) {
  return (
    <Drawer open={open} onOpenChange={(o) => !o && onClose()} showSwipeHandle>
      <DrawerContent>
        <DrawerHeader className="items-center gap-2 pt-4">
          <span className="flex size-10 items-center justify-center rounded-full bg-muted">
            <MonitorSmartphone aria-hidden className="size-5" />
          </span>
          <DrawerTitle>{m.mobile_import_title()}</DrawerTitle>
          <DrawerDescription>{m.mobile_import_description()}</DrawerDescription>
        </DrawerHeader>
        <DrawerFooter className="pb-[max(env(safe-area-inset-bottom),1rem)]">
          <Button className="h-11" onClick={onClose}>
            {m.mobile_import_ok()}
          </Button>
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  )
}
