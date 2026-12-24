import { useNavigate, useSearch } from '@tanstack/react-router'
import { useEffect } from 'react'

/**
 * Opens a row for a new task on a tasks page: this one, or else the Program's. The value tells
 * one request from the next.
 */
export function newTaskHref(programId: string, pathname: string): string {
  const page = pathname.endsWith('/tasks') ? pathname : `/p/${programId}/tasks`
  return `${page}?new=${Date.now()}`
}

function withoutNew(prev: Record<string, string | undefined>) {
  const { new: _new, ...rest } = prev
  return rest
}

/** What `newTaskHref` asks for; like a linked task's, the parameter leaves the URL at once. */
export function useLinkedNewTask(): number | null {
  const search = useSearch({ strict: false }) as { new?: unknown }
  const navigate = useNavigate()
  const key = typeof search.new === 'number' ? search.new : null
  useEffect(() => {
    if (key) void navigate({ to: '.', search: withoutNew, replace: true })
  }, [key, navigate])
  return key
}

function withoutTask(prev: Record<string, string | undefined>) {
  const { task: _task, ...rest } = prev
  return rest
}

/** The task's details, on the tasks page of its Program (`useLinkedTask`). */
export const taskHref = (task: { id: string; program_id: string }) =>
  `/p/${task.program_id}/tasks?task=${encodeURIComponent(task.id)}`

/**
 * The task a link points at (`?task=<id>`, e.g. a command palette result). The parameter leaves
 * the URL at once, so a reload or going back does not open it again; the page keeps it open.
 */
export function useLinkedTask(): string | null {
  const search = useSearch({ strict: false }) as { task?: unknown }
  const navigate = useNavigate()
  const id = typeof search.task === 'string' && search.task ? search.task : null
  useEffect(() => {
    if (id) void navigate({ to: '.', search: withoutTask, replace: true })
  }, [id, navigate])
  return id
}
