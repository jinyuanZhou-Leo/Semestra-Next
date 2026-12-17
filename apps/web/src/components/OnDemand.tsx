import { Component, type ReactNode, Suspense } from 'react'
import { toast } from 'sonner'
import { retryFailedLoads } from '@/app/extensions'
import { m } from '@/paraglide/messages'

type Props = {
  /** Whether the user has it open now: a failure while closed shows nothing and no message. */
  open: boolean
  /** Closes it after a failed load, so that opening it again tries again. */
  onFailed: () => void
  children: ReactNode
}

type State = { failed: boolean; wasOpen: boolean }

/**
 * Where something that only a click shows (a dialog, a preview, an edit form) is mounted, its
 * code loading on demand (`preloadable`, CLAUDE.md). It shows nothing while the code loads. When
 * the code cannot be loaded (offline, a flaky network) the page stays as it is: a message says it
 * could not be opened, `onFailed` closes it, and nothing is shown until it is opened again, which
 * loads the code again.
 */
export class OnDemand extends Component<Props, State> {
  state: State = { failed: false, wasOpen: this.props.open }

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true }
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> {
    if (state.failed && props.open && !state.wasOpen) return { failed: false, wasOpen: true }
    return { wasOpen: props.open }
  }

  componentDidCatch(error: unknown) {
    console.error('on_demand_load_failed', error)
    // The next render of the failed code loads it again; there is none until it is opened again.
    retryFailedLoads()
    if (!this.props.open) return
    toast.error(m.common_open_failed())
    this.props.onFailed()
  }

  render() {
    if (this.state.failed) return null
    return <Suspense fallback={null}>{this.props.children}</Suspense>
  }
}
