import type { DuplicateFile } from '@semestra/api-client'
import { useSyncExternalStore } from 'react'
import { onAccountEnd } from '@/app/account-end'

/** A file's row in the uploads panel. */
export type UploadRow = {
  key: string
  name: string
  // `checking`: waiting for the duplicate check (and its question).
  status: 'checking' | 'queued' | 'uploading' | 'done' | 'failed'
  size: number
  // Bytes sent so far, for the panel's progress bar.
  loaded: number
  error?: string
}

/** Where an upload goes: a course folder (null for the top). */
export type UploadTarget = {
  courseId: string
  folderId: string | null
}

/** One file to upload, with its panel row and what the duplicate check knows of it. */
export type UploadJob = { key: string; file: File; entry: DuplicateFile; target: UploadTarget }

/** A batch waiting for the answer to "already exists". */
export type AskedUploads = { all: readonly UploadJob[]; dupes: readonly UploadJob[] }

type State = {
  rows: readonly UploadRow[]
  /** Asked about one at a time, in order. */
  asking: readonly AskedUploads[]
}

const EMPTY: State = { rows: [], asking: [] }

// The uploads under way belong to the signed-in app, not to the files page they were started on
// (M07 §6.1): `UploadsHost` shows them wherever the student goes. What moves them on is in
// `upload-queue.ts`, which only the files pages and the panel load. They outlive the components
// showing them (a change of language mounts the whole app again) and end with the account
// (`onAccountEnd`).
let state = EMPTY
const listeners = new Set<() => void>()

export const uploads = {
  get: () => state,
  set(change: Partial<State>) {
    state = { ...state, ...change }
    for (const listener of listeners) listener()
  },
  reset: () => uploads.set(EMPTY),
  subscribe(listener: () => void) {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
}

onAccountEnd(uploads.reset)

export function useUploads(): State {
  return useSyncExternalStore(uploads.subscribe, uploads.get)
}

/** Whether some of these rows are still to be sent. */
export function uploading(rows: readonly UploadRow[]): boolean {
  return rows.some((row) => row.status !== 'done' && row.status !== 'failed')
}
