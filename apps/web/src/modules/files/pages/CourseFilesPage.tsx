import { useMutation } from '@tanstack/react-query'
import { PAGE_SEARCH, PAGE_TOOLBAR } from '@/lib/page'
import type { FilesItemList, ItemOut } from '@semestra/api-client'
import {
  Download,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Link2,
  Plus,
  Upload,
} from 'lucide-react'
import { Fragment, useDeferredValue, useEffect, useRef, useState } from 'react'
import type { PageProps } from '@/app/extensions'
import { useUiPref } from '@/app/ui-pref'
import { AsyncBoundary } from '@/components/AsyncBoundary'
import { FileDropOverlay } from '@/components/FileDropOverlay'
import { useDialogTarget } from '@/lib/dialog-target'
import { toastError } from '@/lib/errors'
import { SEGMENT, SEGMENTED } from '@/lib/segmented'
import { cn } from '@/lib/utils'
import { SearchInput } from '@/components/SearchInput'
import { m } from '@/paraglide/messages'
import {
  Breadcrumb,
  BreadcrumbEllipsis,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@/ui/breadcrumb'
import { Button } from '@/ui/button'
import { Spinner } from '@/ui/spinner'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/ui/dropdown-menu'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/ui/empty'
import { RowSelectionContext, useRowSelection, useSelectedIds } from '@/components/row-selection'
import { SelectionToolbar } from '@/components/SelectionToolbar'
import { ToggleGroup, ToggleGroupItem } from '@/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/tooltip'
import { useExternalLink } from '@/components/ExternalLink'
import { useMoveTargets } from '../actions'
import { FilesNavBar, FilesNavProvider } from '../components/FilesNav'
import { FileDragArea, useDropFolder } from '../components/FileDrag'
import { FileBrowser, SortMenu, ViewToggle } from '../components/FileBrowser'
import type { ItemAction } from '../components/ItemDialogs'
import { ItemDialogs, OrganizeDialog, preloadFilesDialogs } from '../on-demand'
import { organizeWaits, useOrganizeOpen, useOrganizeStart, useOrganizeState } from '../organizing'
import { PreviewDialog } from '../preview'
import { SearchResults, useContentSearch } from '../components/SearchResults'
import { type Uploads, useUploads } from '../components/Uploads'
import { UsageBar } from '../components/UsageBar'
import { draggedBack } from '../drag-out'
import { type Target, canMoveInto, folderTree, targetKey } from '../folders'
import { searchTerms } from '../highlight'
import { matchNames } from '../search-names'
import { useDebounced } from '@/hooks/use-debounced'
import { useFileDrop } from '@/lib/file-drop'
import { useFilesLocation, usePreviewLocation } from '../location'
import { downloadTarget, useCourseFiles } from '../queries'
import type { TermFiles } from '../term-files'
import { downloadArchive } from '../download'
import { OnDemand } from '@/components/OnDemand'

/** The `files` page of a course (M07 §6.1). */
export default function CourseFilesPage({ scope }: PageProps) {
  const courseId = scope.kind === 'course' ? scope.courseId : ''
  return (
    <AsyncBoundary query={useCourseFiles(courseId)}>
      {(list) => (
        <FilesNavProvider key={courseId}>
          <CourseFiles list={list} courseId={courseId} programId={scope.programId} />
        </FilesNavProvider>
      )}
    </AsyncBoundary>
  )
}

/** The term a course is opened from on the term's files page, which a search can widen to. */
export type TermScope = {
  id: string
  files: TermFiles
  /** Opens a folder of another course of the term. */
  openFolder: (courseId: string, folderId: string) => void
}

/**
 * Where a search looks (M07 §6.1): the folder shown (at a course's top level on a term page, the
 * course) or everything the page holds: the course, or on a term page the term.
 */
type SearchScope = 'folder' | 'course' | 'term'

const SCOPE_LABELS: Record<SearchScope, () => string> = {
  folder: () => m.files_search_scope_folder(),
  course: () => m.files_search_scope_course(),
  term: () => m.files_search_scope_term(),
}

/**
 * A course's files with its folders, searching and uploads. On the term page it is one course
 * folder: `name` is the course's crumb, `up` the crumb before it, back to the courses, and `term`
 * the term a search can widen to.
 */
export function CourseFiles({
  list,
  courseId,
  programId,
  name,
  up,
  term,
  uploads: shared,
}: {
  list: FilesItemList
  courseId: string
  programId: string
  name?: string
  up?: { label: string; onClick: () => void }
  term?: TermScope
  /** Uploads owned by the term page, so they outlive leaving this course. */
  uploads?: Uploads
}) {
  const fileInput = useRef<HTMLInputElement>(null)
  const [view] = useUiPref<'list' | 'grid'>('files.view', 'list')
  const location = useFilesLocation()
  const [search, setSearch] = useState('')
  // The scope picked for this search; a new search starts where the student is.
  const [picked, setPicked] = useState<SearchScope | null>(null)
  const action = useDialogTarget<ItemAction>()
  const preview = usePreviewLocation(location)
  const link = useExternalLink()
  const organizeState = useOrganizeState(courseId)
  const organize = useOrganizeStart(courseId)
  const organizing = useOrganizeOpen(location)

  // The folders down to the one last shown: if it goes away (here or in another tab), the page
  // goes up to the nearest one still there.
  const [path, setPath] = useState<readonly string[]>([])
  const byId = new Map(list.folders.map((f) => [f.id, f]))
  const folder =
    byId.get(location.folder ?? '') ??
    (location.folder ? byId.get(path.findLast((id) => byId.has(id)) ?? '') : undefined) ??
    null
  const currentId = folder?.id ?? null
  const trail: { id: string; name: string }[] = []
  let step = folder
  while (step) {
    trail.unshift({ id: step.id, name: step.name })
    step = byId.get(step.parent_id ?? '') ?? null
  }
  const trailIds = trail.map((crumb) => crumb.id)
  // A deep path (folders go three levels down) keeps its last two folders and folds the one
  // before into a menu, so the names never run out of the toolbar's row.
  const folded = trail.length > 2 ? trail.slice(0, -2) : []
  const visibleTrail = trail.slice(folded.length)
  if (trailIds.join('/') !== path.join('/')) setPath(trailIds)
  // Name matches and the results view follow the text a moment behind the box (React's deferred
  // render): typing stays responsive however many files match, with no wait added once it stops.
  const needle = useDeferredValue(search.trim())
  const searching = needle.length > 0
  if (!searching && picked !== null) setPicked(null)
  // This folder (or on a term page this course) and everything the page holds.
  const narrow: SearchScope = folder ? 'folder' : 'course'
  const wide: SearchScope = term ? 'term' : 'course'
  const scopes = narrow === wide ? [wide] : [narrow, wide]
  const searchScope = picked !== null && scopes.includes(picked) ? picked : narrow
  // On a term page a file found anywhere in the term is previewed here too.
  const fileGone = term
    ? term.files.gone(location.file)
    : location.file !== null && !list.items.some((i) => i.id === location.file)
  const folderGone = location.folder !== currentId
  useEffect(() => {
    if (folderGone || fileGone)
      location.go({ folder: currentId, file: fileGone ? null : location.file }, { replace: true })
  }, [folderGone, fileGone, currentId, location])

  const own = useUploads()
  const uploads = shared ?? own
  const upload = (files: readonly File[], into: string | null = currentId) =>
    uploads.start(files, { courseId, folderId: into })
  // The folder the dragged files are over, if any; otherwise they go into the open one.
  const [dropFolderId, setDropFolderId] = useState<string | null>(null)

  const query = useDebounced(search, 300)
  const contentSearch = useContentSearch(
    programId,
    query,
    searchScope === 'term' && term
      ? { termId: term.id }
      : searchScope === 'folder' && currentId
        ? { courseIds: [courseId], folderId: currentId }
        : { courseIds: [courseId] },
  )

  const childFolders = list.folders.filter((f) => f.parent_id === currentId)
  const childItems = list.items.filter((i) => i.folder_id === currentId)
  const setFolderId = (id: string | null) => location.go({ folder: id, file: null })
  const shown: Target[] = [
    ...childFolders.map((f): Target => ({ type: 'folder', folder: f })),
    ...childItems.map((i): Target => ({ type: 'item', item: i })),
  ]
  // Search results take the list's place, so while searching no row is on screen to act on.
  // Selection belongs to the folder shown: opening another one (or going back) starts over.
  const selection = useRowSelection(searching ? [] : shown.map(targetKey), currentId)
  const clearSelection = selection.clear

  const move = useMoveTargets(courseId)
  /** Files dragged out of the desktop app's window and back in are moved, not uploaded again. */
  const drop = (files: readonly File[], into: string | null = currentId) => {
    const asked = draggedBack(courseId, files)
    if (!asked) return upload(files, into)
    void asked.then((back) => {
      if (!back) upload(files, into)
      else if (canMoveInto(back, into, folderTree(list.folders)))
        move.mutate({ targets: back, folderId: into, onDone: clearSelection })
    })
  }
  const dragging = useFileDrop(drop)

  /** The checked entries, read when a drag or an action starts: the page does not follow them. */
  const selected = () => {
    const checked = new Set(selection.selected())
    return shown.filter((t) => checked.has(targetKey(t)))
  }

  const names =
    searchScope === 'term' && term
      ? matchNames(needle, term.files.loaded)
      : matchNames(needle, [list], searchScope === 'folder' ? currentId : null)

  const open = (item: ItemOut) => {
    if (item.kind === 'link' && item.url) link.open(item.url)
    else preview.show({ itemId: item.id })
  }
  const pickFiles = () => fileInput.current?.click()
  const empty = list.items.length === 0 && list.folders.length === 0

  return (
    <RowSelectionContext value={selection}>
      <FileDragArea
        courseId={courseId}
        folders={list.folders}
        items={list.items}
        selected={selected}
        onMoved={clearSelection}
      >
        <div
          className="relative flex flex-col gap-3"
          // Nearly every move over the page heads for a file or a file's action: the preview and
          // the dialogs load before the click.
          onPointerEnter={preloadFilesDialogs}
          onFocus={preloadFilesDialogs}
        >
          <div className={PAGE_TOOLBAR}>
            <SelectionToolbar
              countLabel={(count) => m.common_selected_count({ count })}
              label={m.files_batch_actions()}
              actions={
                <>
                  <DownloadSelected courseId={courseId} shown={shown} />
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => action.show({ kind: 'move', targets: selected() })}
                  >
                    {m.files_move_to()}
                  </Button>
                  <Button
                    variant="destructive"
                    size="sm"
                    onClick={() => action.show({ kind: 'delete', targets: selected() })}
                  >
                    {m.common_delete()}
                  </Button>
                </>
              }
            >
              <div className="flex min-w-0 items-center gap-2">
                <SearchInput
                  className={PAGE_SEARCH}
                  label={m.files_search()}
                  value={search}
                  onValueChange={setSearch}
                />
                {searching && scopes.length > 1 ? (
                  <ToggleGroup
                    size="sm"
                    className={cn(SEGMENTED, 'min-w-0')}
                    aria-label={m.files_search_scope()}
                    value={[searchScope]}
                    onValueChange={(value) => {
                      const next = scopes.find((s) => s === value[0])
                      if (next) setPicked(next)
                    }}
                  >
                    {scopes.map((s) => (
                      <ToggleGroupItem key={s} value={s} className={SEGMENT}>
                        {SCOPE_LABELS[s]()}
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                ) : null}
              </div>
            </SelectionToolbar>
            <div className="ml-auto flex items-center gap-2">
              {view === 'grid' ? <SortMenu /> : null}
              <ViewToggle />
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={organize.starting}
                      onClick={() => {
                        // What is under way (or waits for review) opens; otherwise it starts.
                        if (!organizeWaits(organizeState.data)) organize.start()
                        organizing.setOpen(true)
                      }}
                    />
                  }
                >
                  <FolderInput aria-hidden />
                  {m.files_organize()}
                </TooltipTrigger>
                <TooltipContent>{m.files_organize_tooltip()}</TooltipContent>
              </Tooltip>
              <DropdownMenu>
                <DropdownMenuTrigger render={<Button variant="outline" size="sm" />}>
                  <Plus aria-hidden />
                  {m.files_new()}
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    onClick={() => action.show({ kind: 'new-folder', parentId: currentId })}
                  >
                    <FolderPlus aria-hidden />
                    {m.files_new_folder()}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => action.show({ kind: 'new-link', folderId: currentId })}
                  >
                    <Link2 aria-hidden />
                    {m.files_add_link()}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <Button size="sm" onClick={pickFiles}>
                <Upload aria-hidden />
                {m.files_upload()}
              </Button>
              <input
                ref={fileInput}
                type="file"
                multiple
                hidden
                aria-hidden
                tabIndex={-1}
                onChange={(event) => {
                  upload([...(event.target.files ?? [])])
                  event.target.value = ''
                }}
              />
            </div>
          </div>

          {/* Always one line tall, so opening a folder or searching never moves the list. */}
          <div className="flex h-8 items-center">
            <FilesNavBar
              up={folder ? () => setFolderId(folder.parent_id) : (up?.onClick ?? null)}
              onNavigate={() => setSearch('')}
            />
            {searching ? (
              <p className="truncate text-sm text-muted-foreground">
                {m.files_search_results_for({ query: needle })}
              </p>
            ) : (
              <Breadcrumb className="min-w-0">
                {/* One line: long folder names are cut short instead of wrapping under the buttons. */}
                <BreadcrumbList className="flex-nowrap">
                  {up ? (
                    <>
                      <BreadcrumbItem className="max-w-48 shrink-0">
                        <BreadcrumbLink
                          render={(props) => (
                            <button
                              type="button"
                              {...props}
                              title={up.label}
                              onClick={up.onClick}
                            />
                          )}
                        >
                          {up.label}
                        </BreadcrumbLink>
                      </BreadcrumbItem>
                      <BreadcrumbSeparator className="shrink-0" />
                    </>
                  ) : null}
                  <BreadcrumbItem className={trail.length === 0 ? 'min-w-0' : 'max-w-48 shrink-0'}>
                    {trail.length === 0 ? (
                      <BreadcrumbPage className="truncate" title={name ?? m.files_all_files()}>
                        {name ?? m.files_all_files()}
                      </BreadcrumbPage>
                    ) : (
                      <DropCrumb
                        folderId={null}
                        name={name ?? m.files_all_files()}
                        onClick={() => setFolderId(null)}
                      />
                    )}
                  </BreadcrumbItem>
                  {folded.length > 0 ? (
                    <>
                      <BreadcrumbSeparator className="shrink-0" />
                      <BreadcrumbItem className="shrink-0">
                        <DropdownMenu>
                          <DropdownMenuTrigger
                            render={
                              <button
                                type="button"
                                aria-label={m.files_breadcrumb_folded()}
                                className="flex items-center rounded-md hover:text-foreground"
                              />
                            }
                          >
                            <BreadcrumbEllipsis className="size-6" />
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="start">
                            {folded.map((crumb) => (
                              <DropdownMenuItem
                                key={crumb.id}
                                onClick={() => setFolderId(crumb.id)}
                              >
                                <Folder aria-hidden />
                                {crumb.name}
                              </DropdownMenuItem>
                            ))}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </BreadcrumbItem>
                    </>
                  ) : null}
                  {visibleTrail.map((crumb, index) => (
                    <Fragment key={crumb.id}>
                      <BreadcrumbSeparator className="shrink-0" />
                      <BreadcrumbItem
                        className={
                          index === visibleTrail.length - 1 ? 'min-w-0' : 'max-w-48 shrink-0'
                        }
                      >
                        {index === visibleTrail.length - 1 ? (
                          <BreadcrumbPage className="truncate" title={crumb.name}>
                            {crumb.name}
                          </BreadcrumbPage>
                        ) : (
                          <DropCrumb
                            folderId={crumb.id}
                            name={crumb.name}
                            onClick={() => setFolderId(crumb.id)}
                          />
                        )}
                      </BreadcrumbItem>
                    </Fragment>
                  ))}
                </BreadcrumbList>
              </Breadcrumb>
            )}
          </div>

          {searching ? (
            <SearchResults
              needle={needle}
              folderMatches={names.folders}
              nameMatches={names.items}
              hits={contentSearch.data?.results ?? []}
              loading={query.trim().length >= 2 && (contentSearch.isFetching || search !== query)}
              pendingNames={(contentSearch.data?.pending_items ?? []).map((p) => p.display_name)}
              limited={contentSearch.data?.usage_limited ?? false}
              courseName={searchScope === 'term' ? term?.files.courseName : undefined}
              onOpenFolder={(f) => {
                if (f.course_id !== courseId) {
                  term?.openFolder(f.course_id, f.id)
                  return
                }
                setSearch('')
                setFolderId(f.id)
              }}
              onOpenItem={open}
              onOpenHit={(hit) =>
                preview.show({
                  itemId: hit.item_id,
                  page: hit.page_from,
                  terms: searchTerms(query),
                })
              }
              onClear={() => setSearch('')}
            />
          ) : empty ? (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <FolderOpen aria-hidden />
                </EmptyMedia>
                <EmptyTitle>{m.files_empty_title()}</EmptyTitle>
                <EmptyDescription>{m.files_empty_description()}</EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Button onClick={pickFiles}>{m.files_upload()}</Button>
              </EmptyContent>
            </Empty>
          ) : childFolders.length === 0 && childItems.length === 0 ? (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <FolderOpen aria-hidden />
                </EmptyMedia>
                <EmptyTitle>{m.files_folder_empty_title()}</EmptyTitle>
                <EmptyDescription>{m.files_folder_empty_description()}</EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Button onClick={pickFiles}>{m.files_upload()}</Button>
              </EmptyContent>
            </Empty>
          ) : (
            <FileBrowser
              list={list}
              folderId={currentId}
              view={view}
              handlers={{
                open,
                openFolder: setFolderId,
                act: action.show,
                programId,
                drop: { setOver: setDropFolderId, drop: (id, files) => drop(files, id) },
              }}
              dropOver={dropFolderId}
            />
          )}

          <UsageBar />

          {dragging ? (
            // The list stays visible, so a file can be dropped on one of its folders.
            <FileDropOverlay
              label={m.files_drop_here({
                folder:
                  list.folders.find((f) => f.id === dropFolderId)?.name ??
                  trail.at(-1)?.name ??
                  name ??
                  m.files_all_files(),
              })}
            />
          ) : null}

          {shared ? null : uploads.panel}
          {shared ? null : uploads.dialog}
          {link.dialog}
          {action.target ? (
            <OnDemand open={action.open} onFailed={action.close}>
              <ItemDialogs
                courseId={courseId}
                folders={list.folders}
                items={list.items}
                action={action.target}
                open={action.open}
                onOpenChangeComplete={action.props.onOpenChangeComplete}
                onClose={action.close}
                onDone={clearSelection}
              />
            </OnDemand>
          ) : null}
          {preview.target ? (
            <OnDemand open={preview.props.open} onFailed={() => preview.props.onOpenChange(false)}>
              <PreviewDialog target={preview.target} {...preview.props} />
            </OnDemand>
          ) : null}
          {organizing.shown ? (
            <OnDemand open={organizing.open} onFailed={() => organizing.setOpen(false)}>
              <OrganizeDialog
                courseId={courseId}
                list={list}
                open={organizing.open}
                onOpenChange={organizing.setOpen}
              />
            </OnDemand>
          ) : null}
        </div>
      </FileDragArea>
    </RowSelectionContext>
  )
}

/**
 * "Download" for the checked entries: one file is a link, more (or a folder) an archive. It reads
 * the checked rows itself, so the page does not render again when one is checked.
 */
function DownloadSelected({ courseId, shown }: { courseId: string; shown: readonly Target[] }) {
  const ids = useSelectedIds()
  const download = downloadTarget(
    courseId,
    shown.filter((t) => ids.includes(targetKey(t))),
  )
  const archive = useMutation({ mutationFn: downloadArchive, onError: toastError })
  if (download?.archive) {
    return (
      <Button
        variant="outline"
        size="sm"
        disabled={archive.isPending}
        onClick={() => archive.mutate(download)}
      >
        {archive.isPending ? <Spinner /> : <Download aria-hidden />}
        {m.files_download()}
      </Button>
    )
  }
  if (!download) return null
  return (
    <Button
      variant="outline"
      size="sm"
      nativeButton={false}
      // oxlint-disable-next-line jsx-a11y/anchor-has-content -- the content arrives through `props`
      render={(props) => <a {...props} href={download.url} download />}
    >
      <Download aria-hidden />
      {m.files_download()}
    </Button>
  )
}

/** A folder in the breadcrumb: opens it, and takes files dragged onto it. */
function DropCrumb({
  folderId,
  name,
  onClick,
}: {
  folderId: string | null
  name: string
  onClick: () => void
}) {
  const drop = useDropFolder(folderId, name, 'crumb')
  return (
    <BreadcrumbLink
      render={(props) => (
        <button
          type="button"
          {...props}
          title={name}
          ref={drop.attach}
          data-drop-target={drop.over ? '' : undefined}
          onClick={onClick}
        />
      )}
      className="truncate rounded-md transition-[background-color,box-shadow,color] data-drop-target:bg-primary/10 data-drop-target:text-primary data-drop-target:ring-4 data-drop-target:ring-primary/10"
    >
      {name}
    </BreadcrumbLink>
  )
}
