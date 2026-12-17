import { Fragment, useEffect, useState } from 'react'
import { AppOnDemand } from '@/components/OnDemand'
import { whenSettled } from '@/lib/when-settled'
import { isPhone } from '@/app/device'
import { m } from '@/paraglide/messages'
import { getLocale } from '@/paraglide/runtime'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/ui/dialog'
import { Item, ItemActions, ItemContent, ItemGroup, ItemSeparator, ItemTitle } from '@/ui/item'
import { Kbd } from '@/ui/kbd'
import { preloadableNamed, scopePath } from '../extensions'
import { formatHotkey, useHotkey, useListedHotkeys } from '../hotkeys'
import { useModules, usePages } from '../registry'
import { openCommandPalette, setPalette, usePaletteState, useHostAction } from './bus'
import { useCommandContext } from './context'
import { loadPinyin } from './pinyin'

// The palette stays out of the first bundle: it loads the first time it opens, or once the page
// has settled, whichever comes first. Not then on a phone, where only a hardware keyboard opens it
// (⌘K/Ctrl+K). Its pinyin dictionary loads when a Latin query meets Chinese entries
// (`usePinyinMatch`); with a Chinese interface the palette's own commands are Chinese, so every
// such query would wait for it: it loads once the page has settled then (below), and the first
// Latin query does not wait. In English, the first Latin letter typed over Chinese entries (files,
// courses) shows a loading row until it arrives; that is kept: loading it up front would cost
// every English user the download for entries few have.
const CommandPalette = preloadableNamed(() => import('./CommandPalette'), 'CommandPalette')

function HotkeysHelp({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const hotkeys = useListedHotkeys()
  const seen = new Set<string>()
  const rows = hotkeys.filter((hotkey) => {
    const id = `${hotkey.keys}|${hotkey.description()}`
    if (seen.has(id)) return false
    seen.add(id)
    return true
  })
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{m.hotkeys_title()}</DialogTitle>
        </DialogHeader>
        <ItemGroup className="gap-0">
          {rows.map((hotkey, index) => (
            <Fragment key={hotkey.id}>
              {index > 0 ? <ItemSeparator className="my-0" /> : null}
              <Item render={<li />} size="xs" className="px-0">
                <ItemContent>
                  <ItemTitle className="font-normal">{hotkey.description()}</ItemTitle>
                </ItemContent>
                <ItemActions>
                  <Kbd>{formatHotkey(hotkey.keys)}</Kbd>
                </ItemActions>
              </Item>
            </Fragment>
          ))}
        </ItemGroup>
      </DialogContent>
    </Dialog>
  )
}

function closePalette() {
  setPalette({ open: false, query: '' })
}

/**
 * The global shortcuts and what they open (M10 §5.5): the command palette, the assistant (when a
 * module provides one), "go to today", and this list (`?`). Mounted in the signed-in layout.
 */
export function CommandCenter() {
  const ctx = useCommandContext()
  const palette = usePaletteState()
  const [helpOpen, setHelpOpen] = useState(false)
  const assistant = useModules().find((module) => module.assistant)?.assistant
  const program = { kind: 'program', programId: ctx.programId ?? '' } as const
  const hasToday = usePages(program).some((page) => page.id === 'today') && !!ctx.programId
  const [settled, setSettled] = useState(false)
  useEffect(
    () =>
      isPhone()
        ? undefined
        : whenSettled(() => {
            setSettled(true)
            if (getLocale() === 'zh-CN') loadPinyin().catch(() => undefined)
          }),
    [],
  )

  useHotkey('mod+k', () => (palette.open ? closePalette() : openCommandPalette()), {
    description: m.hotkeys_palette,
    order: 10,
    allowInInputs: true,
  })
  useHotkey('mod+j', () => assistant?.open(ctx), {
    enabled: assistant !== undefined,
    description: m.hotkeys_assistant,
    order: 20,
    allowInInputs: true,
  })
  useHotkey('g>t', () => ctx.navigate(scopePath(program, 'today')), {
    enabled: hasToday,
    description: m.hotkeys_today,
    order: 40,
  })
  useHotkey('?', () => setHelpOpen(true), { description: m.hotkeys_help, order: 90, useKey: true })
  useHostAction('hotkeys.help', () => setHelpOpen(true))

  return (
    <>
      {palette.open || settled ? (
        // A failed load (offline, a new deploy) leaves the page and is tried again the next time
        // the palette opens. So is anything the palette throws (a module's command or search
        // source): it closes instead of taking the app down.
        <AppOnDemand open={palette.open} onFailed={closePalette}>
          <CommandPalette />
        </AppOnDemand>
      ) : null}
      <HotkeysHelp open={helpOpen} onOpenChange={setHelpOpen} />
    </>
  )
}
