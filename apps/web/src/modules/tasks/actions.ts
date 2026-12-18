import {
  type SavedTask,
  type Task,
  type TaskCreateInputBody,
  type TaskList,
  type TaskPage,
  type TaskUpdateInputBody,
  tasksItemComplete,
} from '@semestra/api-client'
import {
  tasksItemClearCompletedMutation,
  tasksItemCompleteMutation,
  tasksItemCreateMutation,
  tasksItemDeleteMutation,
  tasksItemGetQueryKey,
  tasksItemMoveMutation,
  tasksItemUpdateMutation,
  tasksListCreateMutation,
  tasksListDeleteMutation,
  tasksListReorderMutation,
  tasksListUpdateMutation,
} from '@semestra/api-client/react-query'
import { partialMatchKey, useMutation, useQueryClient } from '@tanstack/react-query'
import { operation, putInLists, removeFromLists } from '@/app/cache-lists'
import { cacheChange, useOptimisticMutation } from '@/app/optimistic'
import { toast } from 'sonner'
import { toastError } from '@/lib/errors'
import { m } from '@/paraglide/messages'
import { sendKeepalive } from '@/lib/keepalive'
import { cancelCompletion, scheduleCompletion } from './completion'
import { addTask, invalidateTasks, taskQueryKeys } from './queries'

type TaskQueryParams = {
  view?: string
  completed?: 'exclude' | 'include' | 'only'
  sort?: string
}

/** The cached task pages, each with `patch` applied (a task that leaves a page leaves its total). */
function pagesChange(patch: (page: TaskPage, params: TaskQueryParams) => Task[]) {
  return cacheChange<TaskPage>(
    { predicate: (query) => taskQueryKeys.isItemQuery(query.queryKey) },
    (page, key) => {
      const items = patch(page, taskQueryKeys.params(key))
      return { ...page, items, total: page.total - (page.items.length - items.length) }
    },
  )
}

/**
 * A failure is toasted (and an optimistic change rolled back) by the mutation itself, so the
 * action does not reject: it resolves with what was saved, or `undefined` when nothing was.
 */
function settle<T>(saving: Promise<T>): Promise<T | undefined> {
  return saving.catch(() => undefined)
}

/**
 * The term page a task is saved on (M05 §10): its term and the list open there. The server
 * answers whether the task left that page (`left_for`); the page then says where it went.
 */
export type ViewedTerm = { termId: string; listId?: string; open: (termId: string) => void }

/** A saved task the page no longer shows because its term is another one: say which, with a way there. */
function announceLeft(saved: SavedTask, verb: 'added' | 'moved', viewing: ViewedTerm) {
  const term = saved.left_for
  if (!term) return
  const params = { term: term.name }
  toast(verb === 'added' ? m.tasks_added_to_term(params) : m.tasks_moved_to_term(params), {
    action: { label: m.tasks_open_term(), onClick: () => viewing.open(term.id) },
  })
}

/**
 * Every change a task view can make, each refreshing the task queries and toasting failures.
 * `actions` stays the same object while the mutations run, so the rows handed it are not
 * re-rendered; `pending` (adding, deleting or clearing in progress) is kept out of it for that.
 */
export function useTaskActions(viewing?: ViewedTerm) {
  const queryClient = useQueryClient()
  // Sent with each create and edit, so the answer can say whether the task left the page.
  const onPage = viewing ? { term_id: viewing.termId, list_id: viewing.listId ?? null } : undefined
  const refresh = () => invalidateTasks(queryClient)
  const shared = { onError: toastError, onSettled: refresh }
  // Edits of one task go to the server in the order they were made (edits of different tasks
  // go out together); the lists refetch once the last one is answered.
  const inOrder = {
    scope: 'tasks',
    key: ({ path }: { path: { task_id: string } }) => path.task_id,
    refresh,
  }
  // A new task shows in the list it was added to as soon as it is saved; the refetch then puts
  // it where the server orders it, and in the counts and other views.
  const create = useMutation({
    ...tasksItemCreateMutation(),
    ...shared,
    onSuccess: (saved, { body }) => addTask(queryClient, saved, body.viewing),
  })
  // Edits, checking a task off and dragging it are applied to the cached lists right away, so
  // a chip or a flag changes as it is clicked.
  const update = useOptimisticMutation(tasksItemUpdateMutation(), {
    ...inOrder,
    changes: ({ path, body }) => {
      const { viewing: _viewing, ...fields } = body
      return [
        pagesChange((page) =>
          page.items.map((t) => (t.id === path.task_id ? ({ ...t, ...fields } as Task) : t)),
        ),
        // The task read on its own (an announcement's to-do) changes with the lists.
        cacheChange<Task>(
          { queryKey: tasksItemGetQueryKey({ path }) },
          (one) =>
            ({
              ...one,
              ...fields,
            }) as Task,
        ),
      ]
    },
  })
  const complete = useOptimisticMutation(tasksItemCompleteMutation(), {
    ...inOrder,
    changes: ({ path, body }) => [
      // The task leaves the lists it no longer belongs to; the finished list fills on refetch.
      pagesChange((page, params) => {
        const showsFinished = params.completed === 'only' || params.view === 'completed'
        return body.completed === showsFinished
          ? page.items
          : page.items.filter((t) => t.id !== path.task_id)
      }),
    ],
  })
  const move = useOptimisticMutation(tasksItemMoveMutation(), {
    ...inOrder,
    // Where a task lands depends on the moves before it: every move waits for the last.
    key: () => 'moves',
    changes: ({ path, body }) =>
      // Changing list waits for the server.
      body.list_id !== undefined
        ? []
        : [
            pagesChange((page, params) => {
              const moving = page.items.find((t) => t.id === path.task_id)
              if (!moving || params.sort !== 'manual' || params.completed === 'only')
                return page.items
              const rest = page.items.filter((t) => t.id !== path.task_id)
              const at = body.before_task_id
                ? rest.findIndex((t) => t.id === body.before_task_id)
                : -1
              rest.splice(at < 0 ? rest.length : at, 0, moving)
              return rest
            }),
          ],
  })
  // What the server answered shows as it answers (M00 §4.7): a deleted task leaves the lists, a
  // list created or renamed is in the list of lists (a new one is opened right away).
  const lists = operation('tasksListList')
  const remove = useMutation({
    ...tasksItemDeleteMutation(),
    ...shared,
    onSuccess: (_data, { path }) =>
      queryClient.setQueriesData<TaskPage>(
        { predicate: (query) => taskQueryKeys.isItemQuery(query.queryKey) },
        (page) =>
          page?.items.some((t) => t.id === path.task_id)
            ? {
                ...page,
                items: page.items.filter((t) => t.id !== path.task_id),
                total: page.total - 1,
              }
            : undefined,
      ),
  })
  const clear = useMutation({ ...tasksItemClearCompletedMutation(), ...shared })
  const putList = (list: TaskList) =>
    putInLists(queryClient, lists, [list], (key) =>
      partialMatchKey(key, [{ path: { program_id: list.program_id } }]),
    )
  const createList = useMutation({ ...tasksListCreateMutation(), ...shared, onSuccess: putList })
  const updateList = useMutation({ ...tasksListUpdateMutation(), ...shared, onSuccess: putList })
  const deleteList = useMutation({
    ...tasksListDeleteMutation(),
    ...shared,
    onSuccess: (_data, { path }) => removeFromLists(queryClient, lists, [path.list_id]),
  })
  const reorderLists = useMutation({ ...tasksListReorderMutation(), ...shared })
  // `mutateAsync` stays the same function while a mutation runs; the result objects do not.
  const run = {
    create: create.mutateAsync,
    update: update.mutateAsync,
    complete: complete.mutateAsync,
    move: move.mutateAsync,
    remove: remove.mutateAsync,
    clear: clear.mutateAsync,
    createList: createList.mutateAsync,
    updateList: updateList.mutateAsync,
    deleteList: deleteList.mutateAsync,
    reorderLists: reorderLists.mutateAsync,
  }
  const actions = {
    create: async (programId: string, body: TaskCreateInputBody) => {
      const saved = await settle(
        run.create({ path: { program_id: programId }, body: { ...body, viewing: onPage } }),
      )
      if (saved && viewing) announceLeft(saved, 'added', viewing)
      return saved
    },
    update: async (taskId: string, body: TaskUpdateInputBody) => {
      const saved = await settle(
        run.update({ path: { task_id: taskId }, body: { ...body, viewing: onPage } }),
      )
      if (saved && viewing) announceLeft(saved, 'moved', viewing)
      return saved
    },
    /**
     * Checking a task off waits in place for a few seconds before it is saved (`completion.ts`);
     * unchecking it in that time just stops the wait.
     */
    complete: async (taskId: string, completed: boolean) => {
      if (completed) {
        const options = { path: { task_id: taskId }, body: { completed } }
        scheduleCompletion(taskId, (unloading) =>
          unloading
            ? // The page is going away: a plain request that outlives it (within the page's
              // shared keepalive budget), then fresh lists if the page comes back.
              sendKeepalive(options.body, (keepalive) =>
                tasksItemComplete({ ...options, keepalive }),
              ).then(() => invalidateTasks(queryClient))
            : run.complete(options),
        )
        return
      }
      if (cancelCompletion(taskId)) return
      await settle(run.complete({ path: { task_id: taskId }, body: { completed } }))
    },
    move: (taskId: string, body: { list_id?: string | null; before_task_id?: string | null }) =>
      settle(run.move({ path: { task_id: taskId }, body })),
    remove: (taskId: string) => {
      // A task deleted while it waits to be completed is not completed afterwards.
      cancelCompletion(taskId)
      return settle(run.remove({ path: { task_id: taskId } }))
    },
    clearCompleted: (
      programId: string,
      body: { list_id?: string; term_id?: string; course_id?: string },
    ) => settle(run.clear({ path: { program_id: programId }, body })),
    createList: (programId: string, body: { name: string; term_id?: string | null }) =>
      settle(run.createList({ path: { program_id: programId }, body })),
    renameList: (listId: string, name: string) =>
      settle(run.updateList({ path: { list_id: listId }, body: { name } })),
    deleteList: (listId: string, deleteTasks: boolean) =>
      settle(run.deleteList({ path: { list_id: listId }, query: { delete_tasks: deleteTasks } })),
    reorderLists: (programId: string, listIds: string[]) =>
      settle(run.reorderLists({ path: { program_id: programId }, body: { list_ids: listIds } })),
  }
  const pending = create.isPending || clear.isPending || deleteList.isPending || remove.isPending
  return { actions, pending }
}

export type TaskActions = ReturnType<typeof useTaskActions>['actions']
