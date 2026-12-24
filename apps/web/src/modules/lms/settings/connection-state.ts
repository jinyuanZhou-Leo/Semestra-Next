import type { Connection } from '@semestra/api-client'
import { daysLeft } from './expiry'

/** A sign-in that ends on its own is said a week ahead. */
const EXPIRY_NOTICE_DAYS = 7

export type ConnectionState =
  | { kind: 'ok' }
  | { kind: 'expired' }
  | { kind: 'expiring'; days: number }
  /** `broken`: the connection can't be used; otherwise the last try failed and it still can. */
  | { kind: 'error'; code: string; broken: boolean }

/**
 * The one thing to say about a connection, wherever it shows. A sign-in that ran out explains
 * the refused credentials; one about to does not hide a connection that can't be used, but
 * comes before a passing error, because it is the one the user can act on.
 */
export function connectionState(connection: Connection): ConnectionState {
  const broken = connection.status === 'error' || !connection.has_credentials
  const code = broken
    ? (connection.last_error_code ?? 'lms.credentials_missing')
    : connection.last_error_code
  const days = daysLeft(connection.credentials_hint.expires_at)
  if (days !== null) {
    if (days <= 0) return { kind: 'expired' }
    if (!broken && days <= EXPIRY_NOTICE_DAYS) return { kind: 'expiring', days }
  }
  return code ? { kind: 'error', code, broken } : { kind: 'ok' }
}
