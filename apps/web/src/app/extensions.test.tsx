import { act, render, screen } from '@testing-library/react'
import { startTransition, Suspense } from 'react'
import { expect, test, vi } from 'vitest'
import { PluginBoundary } from './host/PluginBoundary'
import { preload, preloadable } from './extensions'

const Hello = ({ name }: { name: string }) => <p>Hello {name}</p>

test('a preloaded component renders at once, without its Suspense fallback', async () => {
  const Lazy = preloadable(() => Promise.resolve({ default: Hello }))
  await preload(Lazy)
  render(
    <Suspense fallback={<p>loading</p>}>
      <Lazy name="Ada" />
    </Suspense>,
  )
  // Synchronously, before any promise settles.
  expect(screen.getByText('Hello Ada')).toBeInTheDocument()
  expect(screen.queryByText('loading')).not.toBeInTheDocument()
})

test('a failed load is forgotten: the next preload tries again and then renders at once', async () => {
  const load = vi
    .fn<() => Promise<{ default: typeof Hello }>>()
    .mockRejectedValueOnce(new Error('network'))
    .mockResolvedValueOnce({ default: Hello })
  const Lazy = preloadable(load)

  // A failure does not reject: the router must not fail a navigation over it.
  await expect(preload(Lazy)).resolves.toBeUndefined()
  await preload(Lazy)
  expect(load).toHaveBeenCalledTimes(2)
  render(
    <Suspense fallback={<p>loading</p>}>
      <Lazy name="Ada" />
    </Suspense>,
  )
  expect(screen.getByText('Hello Ada')).toBeInTheDocument()
})

test('after a failed preload the page shows its error, not an endless skeleton', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const Lazy = preloadable<{ name: string }>(() => Promise.reject(new Error('gone')))
  await preload(Lazy)
  await act(async () => {
    render(
      <PluginBoundary>
        <Lazy name="Ada" />
      </PluginBoundary>,
    )
  })
  expect(await screen.findByText('Something went wrong here')).toBeInTheDocument()
  vi.restoreAllMocks()
})

test('rendering before the code is there suspends once and resumes without a React warning', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  let resolve: (mod: { default: typeof Hello }) => void = () => {}
  const Lazy = preloadable(() => new Promise<{ default: typeof Hello }>((r) => (resolve = r)))
  // As a navigation renders it: in a transition, so React replays the suspended render.
  const view = render(<Suspense fallback={<p>loading</p>}>{null}</Suspense>)
  await act(async () => {
    startTransition(() =>
      view.rerender(
        <Suspense fallback={<p>loading</p>}>
          <Lazy name="Ada" />
        </Suspense>,
      ),
    )
  })
  await act(async () => resolve({ default: Hello }))
  expect(await screen.findByText('Hello Ada')).toBeInTheDocument()
  // TanStack's lazy component alone calls use() only while loading, which React reports
  // ("called use() to suspend in a previous render but did not call use() when it finished").
  expect(errors).not.toHaveBeenCalled()
  vi.restoreAllMocks()
})

test('"Try again" after a failed load loads the code again, without a React warning', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  let resolve: (mod: { default: typeof Hello }) => void = () => {}
  const load = vi
    .fn<() => Promise<{ default: typeof Hello }>>()
    .mockRejectedValueOnce(new Error('network'))
    .mockImplementationOnce(() => new Promise((r) => (resolve = r)))
  const Lazy = preloadable(load)
  await preload(Lazy)
  await act(async () => {
    render(
      <PluginBoundary>
        <Lazy name="Ada" />
      </PluginBoundary>,
    )
  })
  errors.mockClear()
  await act(async () =>
    startTransition(() => screen.getByRole('button', { name: 'Retry' }).click()),
  )
  expect(load).toHaveBeenCalledTimes(2)
  await act(async () => resolve({ default: Hello }))
  expect(await screen.findByText('Hello Ada')).toBeInTheDocument()
  expect(errors).not.toHaveBeenCalled()
  vi.restoreAllMocks()
})
