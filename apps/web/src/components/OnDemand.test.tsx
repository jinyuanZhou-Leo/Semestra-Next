import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { afterEach, expect, test, vi } from 'vitest'
import { preload, preloadable } from '@/app/extensions'
import { useDialogTarget } from '@/lib/dialog-target'
import { Dialog, DialogContent, DialogTitle } from '@/ui/dialog'
import { Toaster } from '@/ui/sonner'
import { PluginBoundary } from '@/app/host/PluginBoundary'
import { OnDemand } from './OnDemand'

afterEach(() => {
  vi.restoreAllMocks()
  // Toasts outlive a test: the next one's `Toaster` would show them again.
  toast.dismiss()
})

type Props = { open: boolean; onOpenChange: (open: boolean) => void }

function RenameDialog({ open, onOpenChange }: Props) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogTitle>Rename</DialogTitle>
      </DialogContent>
    </Dialog>
  )
}

/** A page with a button that opens a dialog whose code loads on demand. */
function setup(load: () => Promise<{ default: typeof RenameDialog }>) {
  const Lazy = preloadable(load)
  function Page() {
    const rename = useDialogTarget<true>()
    return (
      <main>
        <h1>Tasks</h1>
        <button
          type="button"
          onPointerEnter={() => void preload(Lazy)}
          onClick={() => rename.show(true)}
        >
          Rename list
        </button>
        {rename.target ? (
          <OnDemand open={rename.open} onFailed={rename.close}>
            <Lazy open={rename.open} onOpenChange={rename.props.onOpenChange} />
          </OnDemand>
        ) : null}
      </main>
    )
  }
  render(
    <>
      <Page />
      <Toaster />
    </>,
  )
  return Lazy
}

test('a dialog whose code fails to load leaves the page, says so, and opens on the next click', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const load = vi
    .fn<() => Promise<{ default: typeof RenameDialog }>>()
    // On hover, and again on the click.
    .mockRejectedValueOnce(new Error('offline'))
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue({ default: RenameDialog })
  setup(load)

  await userEvent.click(screen.getByRole('button', { name: 'Rename list' }))
  expect(await screen.findByText("Couldn't open. Check your connection.")).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: 'Tasks' })).toBeInTheDocument()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

  await userEvent.click(screen.getByRole('button', { name: 'Rename list' }))
  expect(await screen.findByRole('dialog', { name: 'Rename' })).toBeInTheDocument()
  expect(load).toHaveBeenCalledTimes(3)
})

test('a failed preload on hover is tried again by the click', async () => {
  const load = vi
    .fn<() => Promise<{ default: typeof RenameDialog }>>()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue({ default: RenameDialog })
  const Lazy = setup(load)

  // The pointer came by and left: the preload failed, with nothing waiting for it.
  await preload(Lazy)
  // A click alone, with no pointer events that would preload again.
  fireEvent.click(screen.getByRole('button', { name: 'Rename list' }))
  expect(await screen.findByRole('dialog', { name: 'Rename' })).toBeInTheDocument()
  expect(load).toHaveBeenCalledTimes(2)
})

test('an error the loaded dialog throws is not taken for a failed load: the boundary above shows it', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  function Broken(): never {
    throw new Error('a bug in the dialog')
  }
  const Lazy = preloadable(async () => ({ default: Broken }))
  function Page() {
    const rename = useDialogTarget<true>()
    return (
      <main>
        <button type="button" onClick={() => rename.show(true)}>
          Rename list
        </button>
        {rename.target ? (
          <OnDemand open={rename.open} onFailed={rename.close}>
            <Lazy />
          </OnDemand>
        ) : null}
      </main>
    )
  }
  render(
    <>
      <PluginBoundary>
        <Page />
      </PluginBoundary>
      <Toaster />
    </>,
  )

  await userEvent.click(screen.getByRole('button', { name: 'Rename list' }))
  expect(await screen.findByText('Something went wrong here')).toBeInTheDocument()
  expect(screen.queryByText("Couldn't open. Check your connection.")).not.toBeInTheDocument()
})
