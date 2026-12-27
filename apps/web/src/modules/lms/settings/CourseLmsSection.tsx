import type { Connection, CourseLink, CourseLinkState, MaterialCounts } from '@semestra/api-client'
import {
  lmsCourseLinkDeleteMutation,
  lmsCourseLinkGetOptions,
  lmsCourseLinkGetQueryKey,
  lmsCourseLinkUpdateMutation,
  lmsCourseListOptions,
  lmsProgramBindingGetOptions,
  lmsSyncRequestMutation,
} from '@semestra/api-client/react-query'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ExternalLink,
  Lightbulb,
  Link2,
  Link2Off,
  RefreshCw,
  Replace,
  TriangleAlert,
} from 'lucide-react'
import { useId, useState } from 'react'
import type { SettingsSectionProps } from '@/app/extensions'
import { RowMenu, SettingRow, SettingsGroup } from '@/app/settings'
import { AsyncBoundary } from '@/components/AsyncBoundary'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { useDialogTarget } from '@/lib/dialog-target'
import { errorMessage, toastError } from '@/lib/errors'
import { useNow } from '@/hooks/use-now'
import { m } from '@/paraglide/messages'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/ui/alert'
import { Button } from '@/ui/button'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/ui/dropdown-menu'
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from '@/ui/item'
import { Skeleton } from '@/ui/skeleton'
import { Switch } from '@/ui/switch'
import { markUpToDate, requestIdOf, withRequestId } from '@/app/own-requests'
import { cacheChange, useOptimisticMutation } from '@/app/optimistic'
import { externalLabel } from '../external'
import { useProviderName, useProviderUis } from '../providers'
import { syncedAgo } from '../sync/status'
import { ConnectionStatus, LogoTile } from './ConnectionsSection'
import { LinkCourseDialog, type LinkTarget, useLinkCourse } from './LinkCourseDialog'
import { ChooseConnection, useOpenConnections } from './ProgramLmsSection'
import { UnlinkMaterials } from './UnlinkMaterials'

/**
 * Course settings → LMS (M09 §7.1): which course on the platform this one is and whether its
 * calendar and assignment changes show up; or, without a link, a
 * button that chooses it.
 */
export function CourseLmsSection({ scope }: SettingsSectionProps) {
  const courseId = scope?.kind === 'course' ? scope.courseId : ''
  const programId = scope?.programId ?? ''
  const state = useQuery(lmsCourseLinkGetOptions({ path: { course_id: courseId } }))
  // Names the connection the list comes from (a student may have several).
  const binding = useQuery(lmsProgramBindingGetOptions({ path: { program_id: programId } }))

  const provider = useProviderName(binding.data?.connection?.provider) ?? m.lms_name()
  // Kept out of what it switches: linking replaces the row it was opened from.
  const linking = useDialogTarget<LinkTarget>()

  return (
    <>
      <AsyncBoundary query={state}>
        {(data) =>
          !data.program_connection_id ? (
            <ChooseConnection programId={programId} />
          ) : data.link ? (
            <LinkedCourse
              link={data.link}
              materials={data.materials ?? null}
              courseId={courseId}
              connection={binding.data?.connection ?? null}
              choose={linking.show}
            />
          ) : (
            <UnlinkedCourse
              programId={programId}
              courseId={courseId}
              provider={provider}
              choose={linking.show}
            />
          )
        }
      </AsyncBoundary>
      <LinkCourseDialog
        {...linking.props}
        programId={programId}
        provider={provider}
        target={linking.target}
        close={linking.close}
      />
    </>
  )
}

function LinkedCourse({
  link,
  materials,
  courseId,
  connection,
  choose,
}: {
  link: CourseLink
  /** The course's materials by where they are kept, for what unlinking does to them. */
  materials: MaterialCounts | null
  courseId: string
  connection: Connection | null
  choose: (target: LinkTarget) => void
}) {
  const queryClient = useQueryClient()
  const syncId = useId()
  const now = useNow()
  const openConnections = useOpenConnections()
  // A connection that needs reconnecting stops every course's sync (M09 表 5c, row 1): told
  // before how the course's last sync went, which says nothing of it.
  const broken =
    connection && (connection.status === 'error' || !connection.has_credentials) ? connection : null
  const Logo = useProviderUis().get(link.provider)?.logo ?? Link2
  const provider = useProviderName(link.provider) ?? link.provider
  const [unlinking, setUnlinking] = useState(false)
  // Each change answers with the course's link as it now is; what else it changes (the
  // Program's lists of links, the sync) follows its event.
  const show = (state: CourseLinkState, variables: object, latest = true) => {
    const queryKey = lmsCourseLinkGetQueryKey({ path: { course_id: courseId } })
    if (latest) queryClient.setQueryData(queryKey, state)
    markUpToDate(queryClient, requestIdOf(variables), { queryKey, exact: true })
  }
  // The switch flips as it is clicked, and back with a toast if the server refuses (M00 §4.7).
  const update = useOptimisticMutation(withRequestId(lmsCourseLinkUpdateMutation()), {
    scope: `lms-course-link:${courseId}`,
    changes: ({ path, body }) => [
      cacheChange<CourseLinkState>(
        { queryKey: lmsCourseLinkGetQueryKey({ path }), exact: true },
        (state) =>
          state.link
            ? {
                ...state,
                link: {
                  ...state.link,
                  sync_enabled: body.sync_enabled ?? state.link.sync_enabled,
                },
              }
            : undefined,
      ),
    ],
    // A newer click's value already shows: an older answer only marks its echo as seen.
    onSuccess: (state, variables, latest) => show(state, variables, latest),
  })
  // Runs in the background; the sync's status line and reminders tell how it went.
  const sync = useMutation({
    ...lmsSyncRequestMutation(),
    onError: toastError,
  })
  const syncNow = () =>
    sync.mutate({
      path: { program_id: link.program_id },
      body: { course_id: courseId, force: true },
    })
  const remove = useMutation({
    ...withRequestId(lmsCourseLinkDeleteMutation()),
    onSuccess: (state, variables) => {
      setUnlinking(false)
      show(state, variables)
    },
    onError: (err) => (setUnlinking(false), toastError(err)),
  })
  const title = externalLabel({ code: link.external_code, name: link.external_name ?? '' })

  return (
    <div className="space-y-3">
      <SettingsGroup>
        <Item>
          <ItemMedia>
            <LogoTile logo={Logo} />
          </ItemMedia>
          <ItemContent className="min-w-0">
            <ItemTitle className="w-full">
              <span className="truncate">{title}</span>
            </ItemTitle>
            <ItemDescription className="truncate">
              {[link.external_term, connection?.display_name ?? provider]
                .filter(Boolean)
                .join(' · ')}
            </ItemDescription>
          </ItemContent>
          <ItemActions className="shrink-0 gap-3">
            <span className="flex items-center gap-2 text-xs text-muted-foreground">
              {/* The last sync (M09 表 5c): what the sync panel tells of this course. */}
              {broken ? (
                <ConnectionStatus connection={broken} />
              ) : link.sync_state === 'failed' ? (
                <span className="text-sm text-destructive">{m.lms_link_failed()}</span>
              ) : link.sync_state === 'stale' ? (
                <span className="text-sm text-foreground">{m.lms_link_stale()}</span>
              ) : (
                <span className="text-sm text-foreground">{m.lms_connection_ok()}</span>
              )}
              {/* When it last synced: next to a problem it would read as when it broke. */}
              {link.synced_at && link.sync_state === 'ok' && !broken
                ? m.lms_sync_panel_synced({ ago: syncedAgo(link.synced_at, now) })
                : null}
            </span>
            {link.web_url ? (
              <Button
                variant="ghost"
                size="icon-sm"
                className="text-muted-foreground"
                aria-label={m.lms_open_in({ provider })}
                nativeButton={false}
                render={
                  // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- the Button gives it its aria-label
                  <a href={link.web_url} target="_blank" rel="noreferrer" />
                }
              >
                <ExternalLink aria-hidden />
              </Button>
            ) : null}
            <RowMenu label={m.lms_course_actions({ course: title })}>
              <DropdownMenuItem disabled={sync.isPending || !link.sync_enabled} onClick={syncNow}>
                <RefreshCw aria-hidden />
                {m.lms_sync_now()}
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() =>
                  choose({ courseId, current: { label: title, id: link.external_course_id } })
                }
              >
                <Replace aria-hidden />
                {m.lms_course_change_menu()}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onClick={() => setUnlinking(true)}>
                <Link2Off aria-hidden />
                {m.lms_course_unlink_menu()}
              </DropdownMenuItem>
            </RowMenu>
          </ItemActions>
        </Item>
        <SettingRow
          searchId="sync"
          label={m.lms_course_sync()}
          description={m.lms_course_sync_description({ provider })}
          htmlFor={syncId}
        >
          <Switch
            id={syncId}
            checked={link.sync_enabled}
            onCheckedChange={(on) =>
              update.mutate({ path: { course_id: courseId }, body: { sync_enabled: on } })
            }
          />
        </SettingRow>
      </SettingsGroup>
      {broken ? (
        <Alert variant="destructive">
          <TriangleAlert aria-hidden />
          <AlertTitle>{m.lms_sync_hint_reconnect({ provider })}</AlertTitle>
          <AlertDescription>
            {errorMessage({
              error: { code: broken.last_error_code ?? 'lms.credentials_missing', params: {} },
            })}
          </AlertDescription>
          <AlertAction>
            <Button size="sm" variant="outline" onClick={openConnections}>
              {m.lms_sync_reconnect()}
            </Button>
          </AlertAction>
        </Alert>
      ) : null}
      <ConfirmDialog
        open={unlinking}
        onOpenChange={setUnlinking}
        title={m.lms_course_unlink_title({ course: title })}
        description={m.lms_course_unlink_desc()}
        extra={materials ? <UnlinkMaterials counts={materials} provider={provider} /> : undefined}
        confirmLabel={m.lms_course_unlink()}
        pending={remove.isPending}
        onConfirm={() => remove.mutate({ path: { course_id: courseId } })}
      />
    </div>
  )
}

/**
 * The course is not linked yet: a button that chooses the platform's course. One whose code
 * matches is suggested under it, apart from the setting so it does not read as one.
 */
function UnlinkedCourse({
  programId,
  courseId,
  provider,
  choose,
}: {
  programId: string
  courseId: string
  provider: string
  choose: (target: LinkTarget) => void
}) {
  const all = useQuery(
    lmsCourseListOptions({ path: { program_id: programId }, query: { include_past: true } }),
  )
  const { link, pending } = useLinkCourse(programId)
  const suggestion = all.data?.items.find((c) => c.suggested_course_id === courseId)

  // The suggestion goes under the row: wait for it, so what follows doesn't move down after.
  if (all.isPending) return <Skeleton className="h-16 rounded-2xl" />

  return (
    <div className="space-y-3">
      <SettingsGroup>
        <SettingRow
          label={m.lms_course_pick({ provider })}
          description={m.lms_course_pick_description({ provider })}
        >
          {(labelId) => (
            <Button
              variant="outline"
              size="sm"
              aria-describedby={labelId}
              disabled={pending}
              onClick={() => choose({ courseId })}
            >
              {m.lms_course_choose()}
            </Button>
          )}
        </SettingRow>
      </SettingsGroup>
      {suggestion ? (
        <Alert>
          <Lightbulb aria-hidden />
          <AlertTitle>
            {m.lms_course_suggestion({ provider, course: externalLabel(suggestion) })}
          </AlertTitle>
          <AlertDescription>
            {[suggestion.term, m.lms_course_suggestion_why()].filter(Boolean).join(' · ')}
          </AlertDescription>
          <AlertAction>
            <Button
              size="sm"
              disabled={pending}
              onClick={() => void link(courseId, suggestion).catch(() => undefined)}
            >
              {m.lms_course_link()}
            </Button>
          </AlertAction>
        </Alert>
      ) : null}
    </div>
  )
}
