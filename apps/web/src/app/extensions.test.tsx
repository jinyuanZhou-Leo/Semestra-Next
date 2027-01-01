import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { memo, startTransition, Suspense, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, onTestFinished, test, vi } from 'vitest'
import { PluginBoundary } from './host/PluginBoundary'
import { pageComponent, preload, preloadable } from './extensions'
import type { PageContribution, PageProps } from './extensions'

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

test('a component that had to wait for its code keeps its state when its parent draws again', async () => {
  const Field = ({ label }: { label: string }) => {
    const [text, setText] = useState('')
    return (
      <input aria-label={label} value={text} onChange={(event) => setText(event.target.value)} />
    )
  }
  // The code arrives while React is still on the render that asked for it, and React resumes that
  // render where it waited. That happens only outside act(), which `render` uses.
  const Lazy = preloadable<{ label: string }>(() => Promise.resolve({ default: Field }))
  const page = (label: string) => (
    <Suspense fallback={<p>loading</p>}>
      <Lazy label={label} />
    </Suspense>
  )
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false)
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  onTestFinished(() => {
    root.unmount()
    container.remove()
    vi.unstubAllGlobals()
  })
  root.render(<Suspense fallback={<p>loading</p>}>{null}</Suspense>)
  startTransition(() => root.render(page('first')))
  const input = await screen.findByRole('textbox')
  await userEvent.type(input, '4')
  root.render(page('second'))
  expect(await screen.findByRole('textbox', { name: 'second' })).toBe(input)
  expect(input).toHaveValue('4')
  expect(input).toHaveFocus()
})

test('"Try again" after a failed load loads the code again, without a React warning', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  let resolve: (mod: { default: typeof Hello }) => void = () => {}
  const load = vi
    .fn<() => Promise<{ default: typeof Hello }>>()
    .mockRejectedValueOnce(new Error('network'))
    .mockRejectedValueOnce(new Error('network'))
    .mockImplementationOnce(() => new Promise((r) => (resolve = r)))
  const Lazy = preloadable(load)
  // Failed on preload, and again when the page rendered it (the render tries once more).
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
  expect(load).toHaveBeenCalledTimes(3)
  await act(async () => resolve({ default: Hello }))
  expect(await screen.findByText('Hello Ada')).toBeInTheDocument()
  expect(errors).not.toHaveBeenCalled()
  vi.restoreAllMocks()
})

test('a click that renders it before its code is there resumes once the code arrives', async () => {
  // userEvent clicks inside a synchronous act(): a render that suspended there in use() was
  // left in act's queue and never resumed, so a test had to preload before every click.
  let mounts = 0
  function Counted({ name }: { name: string }) {
    useEffect(() => {
      mounts += 1
    }, [])
    return <p>Hello {name}</p>
  }
  let resolve: (mod: { default: typeof Counted }) => void = () => {}
  const Lazy = preloadable(() => new Promise<{ default: typeof Counted }>((r) => (resolve = r)))
  function Opener() {
    const [count, setCount] = useState(0)
    return (
      <>
        <button onClick={() => setCount(count + 1)}>Open</button>
        {count > 0 ? (
          <Suspense fallback={<p>loading</p>}>
            <Lazy name={`Ada ${count}`} />
          </Suspense>
        ) : null}
      </>
    )
  }
  render(<Opener />)
  await userEvent.click(screen.getByRole('button', { name: 'Open' }))
  expect(screen.getByText('loading')).toBeInTheDocument()
  await act(async () => resolve({ default: Counted }))
  expect(await screen.findByText('Hello Ada 1')).toBeInTheDocument()
  // Later renders show the component itself, not the one that waited: it stays mounted.
  await userEvent.click(screen.getByRole('button', { name: 'Open' }))
  expect(screen.getByText('Hello Ada 2')).toBeInTheDocument()
  expect(mounts).toBe(1)
})

test('a page component made by memo() is the page in every scope, not one per scope', () => {
  const Page = memo(({ scope }: PageProps) => <p>page {scope.kind}</p>)
  const PerScope = preloadable<PageProps>(() => Promise.resolve({ default: () => <p>course</p> }))
  const page = {
    id: 'x',
    scopes: ['course', 'term'],
    title: () => 'x',
    icon: (() => null) as never,
    order: 1,
  } satisfies Omit<PageContribution, 'component'>
  expect(pageComponent({ ...page, component: Page }, 'term')).toBe(Page)
  expect(pageComponent({ ...page, component: { course: PerScope } }, 'course')).toBe(PerScope)
  expect(pageComponent({ ...page, component: { course: PerScope } }, 'term')).toBeUndefined()
})
