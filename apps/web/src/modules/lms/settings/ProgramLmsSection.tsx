import type { Connection } from '@semestra/api-client'
import {
  lmsConnectionListOptions,
  lmsProgramBindingClearMutation,
  lmsProgramBindingGetOptions,
  lmsProgramBindingSetMutation,
  lmsSyncRequestMutation,
} from '@semestra/api-client/react-query'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link2, Link2Off, type LucideIcon, Plus, RefreshCw, Replace, Settings2 } from 'lucide-react'
import { useState } from 'react'
import { refreshed } from '@/app/refreshed'
import type { SettingsSectionProps } from '@/app/extensions'
import { RowMenu, SettingsBlock, SettingsGroup, useSettingsDialog } from '@/app/settings'
import { AsyncBoundary } from '@/components/AsyncBoundary'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { useNow } from '@/hooks/use-now'
import { toastError } from '@/lib/errors'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/ui/dialog'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/ui/dropdown-menu'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/ui/empty'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/ui/select'
import { Spinner } from '@/ui/spinner'
import { useProviderUis } from '../providers'
import { programStateTargets, targetsFilter } from '../queries'
import { syncSummaryOptions, syncedAgo } from '../sync/status'
import { ConnectionItem } from './ConnectionItem'
import { ConnectionStatus, useAddConnection } from './ConnectionsSection'

/** Opens account settings on the LMS connections, e.g. from a Program without one. */
export function useOpenConnections() {
  const settings = useSettingsDialog()
  return () => settings.open({ level: 'account', group: 'lms', section: 'lms-connections' })
}

/** Binds a Program to a connection, or clears it; what it changes is refetched. */
export function useProgramBinding(programId: string) {
  const queryClient = useQueryClient()
  // Refetched here at once, and waited for (1 s at most) so the dialog closes on the new state;
  // the binding's own event then finds nothing left to fetch.
  const done = {
    onSuccess: () => refreshed(queryClient, targetsFilter(programStateTargets(programId))),
    onError: toastError,
  }
  const set = useMutation({ ...lmsProgramBindingSetMutation(), ...done })
  const clear = useMutation({ ...lmsProgramBindingClearMutation(), ...done })
  return {
    bind: (connectionId: string, onDone?: () => void) =>
      set.mutate(
        { path: { program_id: programId }, body: { connection_id: connectionId } },
        { onSuccess: onDone },
      ),
    clear: (onDone?: () => void) =>
      clear.mutate({ path: { program_id: programId } }, { onSuccess: onDone }),
    pending: set.isPending || clear.isPending,
  }
}

/** The account's connections as select items, each with its platform's mark. */
function useConnectionItems(connections: readonly Connection[]) {
  const uis = useProviderUis()
  return connections.map((c) => ({
    value: c.id,
    label: c.display_name,
    Logo: uis.get(c.provider)?.logo ?? Link2,
  }))
}

/**
 * Program settings → LMS → Account (M09 §7.1): the account the Program's courses link through,
 * how its sync is going, and changing it, which waits until no course is linked.
 */
export function ProgramLmsSection({ scope }: SettingsSectionProps) {
  const programId = scope?.programId ?? ''
  const connections = useQuery(lmsConnectionListOptions())
  const state = useQuery(lmsProgramBindingGetOptions({ path: { program_id: programId } }))
  const binding = state.data
  // Until both are there, neither the choice nor the account shows.
  if (!connections.data) return <AsyncBoundary query={connections}>{() => null}</AsyncBoundary>
  if (!binding) return <AsyncBoundary query={state}>{() => null}</AsyncBoundary>
  const bound = connections.data.items.find((c) => c.id === binding.connection_id)
  if (bound) {
    return (
      <BoundConnection
        programId={programId}
        connection={bound}
        connections={connections.data.items}
        linked={binding.link_count}
      />
    )
  }
  return <ChooseConnection programId={programId} />
}

/**
 * The Program has no account yet: choose one of the user's, or add the first right here (it is
 * then the Program's). The same on the Program's page and on a course's.
 */
export function ChooseConnection({ programId }: { programId: string }) {
  const connections = useQuery(lmsConnectionListOptions())
  const binding = useProgramBinding(programId)
  const adding = useAddConnection((connection) => binding.bind(connection.id))
  return (
    <>
      <AsyncBoundary
        query={connections}
        isEmpty={(data) => data.items.length === 0}
        empty={
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Link2 aria-hidden />
              </EmptyMedia>
              <EmptyTitle>{m.lms_connections_empty()}</EmptyTitle>
              <EmptyDescription>{m.lms_connections_empty_hint()}</EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button size="sm" onClick={adding.start}>
                <Plus aria-hidden />
                {m.lms_connection_add()}
              </Button>
            </EmptyContent>
          </Empty>
        }
      >
        {(data) => (
          <SettingsBlock
            searchId="connection"
            title={m.lms_course_unbound_title()}
            description={m.lms_course_unbound_hint()}
          >
            <SettingsGroup>
              {data.items.map((connection) => (
                <ConnectionItem key={connection.id} connection={connection}>
                  <Button
                    size="sm"
                    aria-label={m.lms_binding_use({ name: connection.display_name })}
                    disabled={binding.pending}
                    onClick={() => binding.bind(connection.id)}
                  >
                    {m.lms_onboarding_use()}
                  </Button>
                </ConnectionItem>
              ))}
            </SettingsGroup>
          </SettingsBlock>
        )}
      </AsyncBoundary>
      {adding.dialog}
    </>
  )
}

function BoundConnection({
  programId,
  connection,
  connections,
  linked,
}: {
  programId: string
  connection: Connection
  connections: readonly Connection[]
  /** Courses linked through it: while there are any, it cannot change. */
  linked: number
}) {
  const now = useNow()
  const openConnections = useOpenConnections()
  const status = useQuery(syncSummaryOptions(programId)).data
  const binding = useProgramBinding(programId)
  // Runs in the background; the sync's status line tells how it went.
  const sync = useMutation({ ...lmsSyncRequestMutation(), onError: toastError })
  const [changing, setChanging] = useState(false)
  const [removing, setRemoving] = useState(false)
  const broken = connection.status === 'error' || !connection.has_credentials
  const locked = linked > 0
  const others = connections.filter((c) => c.id !== connection.id)

  return (
    <>
      <SettingsGroup>
        <ConnectionItem connection={connection}>
          <span className="flex items-center gap-2 text-xs text-muted-foreground">
            <ConnectionStatus connection={connection} />
            {status?.syncing ? (
              <span className="flex items-center gap-1.5">
                <Spinner aria-hidden className="size-3.5" />
                {m.lms_binding_syncing()}
              </span>
            ) : status?.synced_at && !broken ? (
              m.lms_sync_panel_synced({ ago: syncedAgo(status.synced_at, now) })
            ) : null}
          </span>
          <RowMenu label={m.lms_connection_actions({ name: connection.display_name })}>
            <DropdownMenuItem
              disabled={broken || sync.isPending || !locked}
              onClick={() =>
                sync.mutate({ path: { program_id: programId }, body: { force: true } })
              }
            >
              <RefreshCw aria-hidden />
              {m.lms_sync_now()}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={openConnections}>
              <Settings2 aria-hidden />
              {m.lms_binding_manage()}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            {others.length ? (
              <LockedItem
                locked={linked}
                icon={Replace}
                label={m.lms_binding_change_menu()}
                onClick={() => setChanging(true)}
              />
            ) : null}
            <LockedItem
              locked={linked}
              destructive
              icon={Link2Off}
              label={m.lms_binding_clear_menu()}
              onClick={() => setRemoving(true)}
            />
          </RowMenu>
        </ConnectionItem>
      </SettingsGroup>
      <ChangeConnectionDialog
        open={changing}
        onOpenChange={setChanging}
        connections={others}
        pending={binding.pending}
        onChange={(id) => binding.bind(id, () => setChanging(false))}
      />
      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        title={m.lms_binding_clear_title({ name: connection.display_name })}
        description={m.lms_binding_clear_desc()}
        confirmLabel={m.lms_binding_clear()}
        pending={binding.pending}
        onConfirm={() => binding.clear(() => setRemoving(false))}
      />
    </>
  )
}

/** A menu item that waits until no course is linked, and says so under its name. */
function LockedItem({
  locked,
  destructive,
  icon: Icon,
  label,
  onClick,
}: {
  locked: number
  destructive?: boolean
  icon: LucideIcon
  label: string
  onClick: () => void
}) {
  return (
    <DropdownMenuItem
      disabled={locked > 0}
      variant={destructive ? 'destructive' : 'default'}
      onClick={onClick}
    >
      <Icon aria-hidden />
      {locked > 0 ? (
        <span className="flex flex-col">
          {label}
          <span className="text-xs text-muted-foreground">
            {m.lms_binding_locked_short({ count: locked })}
          </span>
        </span>
      ) : (
        label
      )}
    </DropdownMenuItem>
  )
}

function ChangeConnectionDialog({
  open,
  onOpenChange,
  connections,
  pending,
  onChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  connections: readonly Connection[]
  pending: boolean
  onChange: (connectionId: string) => void
}) {
  const items = useConnectionItems(connections)
  const [chosen, setChosen] = useState<string | null>(null)
  const value = chosen ?? items[0]?.value ?? null
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{m.lms_binding_change_title()}</DialogTitle>
          <DialogDescription>{m.lms_binding_change_desc()}</DialogDescription>
        </DialogHeader>
        <Select value={value} items={items} onValueChange={setChosen}>
          <SelectTrigger aria-label={m.lms_binding_label()} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {items.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  <item.Logo aria-hidden />
                  {item.label}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {m.common_cancel()}
          </Button>
          <Button
            disabled={!value || pending}
            onClick={() => (value ? onChange(value) : undefined)}
          >
            {m.lms_binding_change()}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
