import { useSyncExternalStore } from 'react'
import { preload, preloadableNamed } from '@/app/extensions'
import { useUiPref } from '@/app/ui-pref'
import { m } from '@/paraglide/messages'
import { DRAFT_PREF } from './wizard/draft'

/**
 * "New term" (M02 §5.6) is a dialog over whatever page it was opened from, like "Add course":
 * every entry point calls `openNewTerm`, and `NewTermHost` (an app-wide overlay) shows it.
 */

/** The wizard's code loads when an entry point is hovered or focused, or when it opens. */
export const TermWizardDialog = preloadableNamed(
  () => import('./wizard/TermWizardDialog'),
  'TermWizardDialog',
)

/** For an entry point's `onPointerEnter`/`onFocus`. */
export function prepareNewTerm() {
  void preload(TermWizardDialog)
}

type Open = { programId: string; id: number }

let current: Open | null = null
let nextId = 1
const listeners = new Set<() => void>()

function emit() {
  for (const listener of listeners) listener()
}

export function openNewTerm(programId: string) {
  prepareNewTerm()
  current = { programId, id: nextId++ }
  emit()
}

export function closeNewTerm() {
  current = null
  emit()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useOpenNewTerm(): Open | null {
  return useSyncExternalStore(subscribe, () => current)
}

/**
 * What a "New term" entry point does and says: it opens the dialog (its code loads on hover or
 * focus), and reads "Continue new term" while a draft is kept.
 */
export function useNewTerm(programId: string) {
  const [draft] = useUiPref<unknown>(DRAFT_PREF, null, { scope: programId })
  return {
    label: draft ? m.academics_term_new_continue() : m.academics_term_new(),
    props: {
      onClick: () => openNewTerm(programId),
      onPointerEnter: prepareNewTerm,
      onFocus: prepareNewTerm,
    },
  }
}
