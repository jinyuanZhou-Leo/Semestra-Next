import { Component, type ReactNode, Suspense } from 'react'
import { toast } from 'sonner'
import { isLoadFailure, retryFailedLoads } from '@/app/extensions'
import { m } from '@/paraglide/messages'

type Props = {
  /** Whether the user has it open now: a failure while closed shows nothing and no message. */
  open: boolean
  /** Closes it after a failed load, so that opening it again tries again. */
  onFailed: () => void
  children: ReactNode
}

type State = { failed: boolean; wasOpen: boolean; thrown?: { error: unknown } }

/**
 * Where something that only a click shows (a dialog, a preview, an edit form) is mounted, its
 * code loading on demand (`preloadable`, CLAUDE.md). It shows nothing while the code loads. When
 * the code cannot be loaded (offline, a flaky network) the page stays as it is: a message says it
 * could not be opened, `onFailed` closes it, and nothing is shown until it is opened again, which
 * loads the code again. Any other error (one the loaded code threw) goes on to the boundary above,
 * as it would without this one: only a failed load is taken for a network problem.
 */
export class OnDemand extends Component<Props, State> {
  state: State = { failed: false, wasOpen: this.props.open }

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return isLoadFailure(error) ? { failed: true } : { thrown: { error } }
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> {
    if (state.failed && props.open && !state.wasOpen) return { failed: false, wasOpen: true }
    return { wasOpen: props.open }
  }

  componentDidCatch(error: unknown) {
    if (!isLoadFailure(error)) return
    console.error('on_demand_load_failed', error)
    // The next render of the failed code loads it again; there is none until it is opened again.
    retryFailedLoads()
    if (!this.props.open) return
    toast.error(m.common_open_failed())
    this.props.onFailed()
  }

  render() {
    // Not ours to handle: thrown again, from here, to the boundary above.
    if (this.state.thrown) throw this.state.thrown.error
    if (this.state.failed) return null
    return <Suspense fallback={null}>{this.props.children}</Suspense>
  }
}
