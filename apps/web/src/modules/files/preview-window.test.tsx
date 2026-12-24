import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test } from 'vitest'
import { useDialogTarget } from '@/lib/dialog-target'
import { installApp, removeApp } from '@/modules/desktop/test-app'
import { renderWithRouter } from '@/test-utils'
import { PreviewDialog, type PreviewTarget } from './preview'
import { previewOfWindow } from './preview-window'

afterEach(removeApp)

function Opener() {
  const preview = useDialogTarget<PreviewTarget>()
  return (
    <>
      <button
        type="button"
        onClick={() => preview.show({ itemId: 'i1', page: 4, terms: ['lab', '期中'] })}
      >
        Open
      </button>
      {preview.target ? <PreviewDialog target={preview.target} {...preview.props} /> : null}
    </>
  )
}

test('in the desktop app a file opens in a window of its own, at the page and words asked for', async () => {
  const { bridge } = installApp()
  renderWithRouter(<Opener />, undefined, { path: '/p/$programId', at: '/p/p1' })
  // Also the second time: nothing of the first is left open here.
  for (const times of [1, 2]) {
    await userEvent.click(await screen.findByRole('button', { name: 'Open' }))
    await waitFor(() => expect(bridge.openWindow).toHaveBeenCalledTimes(times))
  }
  const url = new URL(bridge.openWindow.mock.lastCall![0].url, 'app://semestra')
  expect(url.pathname).toBe('/window/file/i1/p1')
  expect(previewOfWindow('i1', url.search)).toEqual({
    itemId: 'i1',
    page: 4,
    terms: ['lab', '期中'],
  })
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})
