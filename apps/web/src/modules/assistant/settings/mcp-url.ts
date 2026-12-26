import { apiUrl } from '@/lib/api-extras'
import { useUser } from '@/modules/auth/useAuth'

/** The address MCP clients connect to. They run outside the browser, so it is always whole. */
export function useMcpUrl(): string {
  const { connect_origin } = useUser()
  return connect_origin
    ? new URL('/mcp', connect_origin).href
    : new URL(apiUrl('/mcp'), window.location.origin).href
}
