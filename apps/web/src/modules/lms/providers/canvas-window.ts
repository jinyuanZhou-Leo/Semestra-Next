import type { DesktopBridge } from '@semestra/desktop-bridge'

/**
 * Canvas sign-in in the desktop app's own window (M09 §7.1, M19 §4). The app only opens the
 * window and makes the requests; what they are is Canvas' business, and so it is here.
 */
export type SignInWindow = NonNullable<DesktopBridge['signIn']>

/**
 * How long the token is asked to last. Canvas lets a student's last 120 days at most; some
 * schools only 30, and refuse more.
 */
const TOKEN_DAYS = [119, 29] as const

/** Canvas's own top-level pages: what follows one in a path is not where Canvas is installed. */
const PAGES = [
  'about',
  'accounts',
  'calendar',
  'calendar2',
  'conversations',
  'courses',
  'dashboard',
  'files',
  'grades',
  'groups',
  'login',
  'profile',
  'search',
  'users',
]
const PAGE_PATH = new RegExp(`/(${PAGES.join('|')})(/.*)?$`)

/** The school's Canvas as typed, with https when no scheme was given; null if unreadable. */
export function canvasBase(typed: string): URL | null {
  const value = typed.trim()
  if (!value) return null
  const url = URL.parse(value.includes('://') ? value : `https://${value}`)
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) return null
  // An address copied from a page inside Canvas means the site it is on.
  url.pathname = url.pathname.replace(PAGE_PATH, '')
  url.search = ''
  url.hash = ''
  return url
}

/** The address as the connection keeps it. */
export const canvasAddress = (base: URL) => `${base.origin}${base.pathname.replace(/\/+$/, '')}`

/** The config to send for the address typed; one that can't be read is left for the server to refuse. */
export function canvasConfig(config: Record<string, string>): Record<string, string> {
  const base = canvasBase(config.base_url ?? '')
  return base ? { ...config, base_url: canvasAddress(base) } : config
}

export type TokenResult =
  | { status: 'made'; credentials: Record<string, string> }
  /** Canvas does not let this account create tokens. */
  | { status: 'refused' }
  | { status: 'failed' }
  | { status: 'unreachable' }
  /** Canvas is at this other address. */
  | { status: 'moved'; to: string }
  | { status: 'closed' }

/** The user signs in, and a token named "Semestra" is made for the account. */
export async function makeToken(
  signIn: SignInWindow,
  base: URL,
  now = Date.now(),
): Promise<TokenResult> {
  const path = base.pathname.replace(/\/+$/, '')
  const [body, fallback] = TOKEN_DAYS.map((days) => ({
    token: { purpose: 'Semestra', expires_at: new Date(now + days * 86_400_000).toISOString() },
  }))
  const result = await signIn({
    url: `${base.origin}${path}/login`,
    check: `${path}/api/v1/users/self`,
    request: {
      path: `${path}/api/v1/users/self/tokens`,
      body,
      fallback,
      csrf: { cookie: '_csrf_token', header: 'X-CSRF-Token' },
    },
  })
  if (!result) return { status: 'closed' }
  if ('unreachable' in result) return { status: 'unreachable' }
  if ('movedTo' in result) return { status: 'moved', to: result.movedTo }
  if (!('status' in result)) return { status: 'failed' }
  if (result.status === 401 || result.status === 403) return { status: 'refused' }
  if (result.status !== 200) return { status: 'failed' }
  let token: { visible_token?: string; expires_at?: string | null }
  try {
    // Canvas puts this before JSON it answers to a browser session.
    token = JSON.parse(result.body.replace(/^while\(1\);/, ''))
  } catch {
    return { status: 'failed' }
  }
  if (!token.visible_token) return { status: 'failed' }
  return {
    status: 'made',
    credentials: {
      access_token: token.visible_token,
      expires_at: token.expires_at ?? '',
      issued: 'window',
    },
  }
}

/**
 * The school sign-in (`sign_in`): the window takes back the address Canvas ends on, which the
 * user would otherwise copy. Null when the window was closed first; throws if it did not open.
 */
export async function takeCallback(
  signIn: SignInWindow,
  authorizeUrl: string,
): Promise<string | null> {
  const redirect = new URL(authorizeUrl).searchParams.get('redirect_uri')
  if (!redirect) return null
  const result = await signIn({ url: authorizeUrl, redirect: `${redirect}?` })
  if (result && 'unreachable' in result) throw new Error('unreachable')
  return result && 'url' in result ? result.url : null
}
