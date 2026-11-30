import type { RoutineOut } from '@semestra/api-client'
import { m } from '@/paraglide/messages'

export type Permission = RoutineOut['permission']

/** What a routine's runs may do on their own (M12 自动任务 · 权限), least first. */
export const PERMISSIONS: readonly Permission[] = ['read', 'draft', 'write', 'all']

export function permissionLabel(permission: Permission): string {
  switch (permission) {
    case 'read':
      return m.routines_permission_read()
    case 'draft':
      return m.routines_permission_draft()
    case 'write':
      return m.routines_permission_write()
    case 'all':
      return m.routines_permission_all()
  }
}

export function permissionHint(permission: Permission): string {
  switch (permission) {
    case 'read':
      return m.routines_permission_read_description()
    case 'draft':
      return m.routines_permission_draft_description()
    case 'write':
      return m.routines_permission_write_description()
    case 'all':
      return m.routines_permission_all_description()
  }
}
