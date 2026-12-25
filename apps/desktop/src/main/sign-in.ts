import type { DesktopSignIn, DesktopSignInResult } from '@semestra/desktop-bridge'
import { BrowserWindow, session, type Session, type WebContents } from 'electron'

/**
 * A sign-in on another site for the page (M19 §4): a window on that site, in a session of its
 * own that is in memory and emptied afterwards. It has no preload, so nothing of the app can be
 * reached from it, and nothing typed in it is read. What counts as signed in, and what is asked
 * of the site then, the page says.
 */
export class SignIn {
  /** The sessions of the sign-in windows, which the app's own rules do not apply to. */
  readonly #sessions = new WeakSet<Session>()
  #window: BrowserWindow | null = null
  /** The window of the page that asked. */
  #parent: BrowserWindow | null = null
  #count = 0

  has(contents: Session): boolean {
    return this.#sessions.has(contents)
  }

  /** Closes the sign-in the page in `parent` asked for, if it is still open. */
  cancel(parent: BrowserWindow): void {
    if (this.#parent === parent) this.#window?.destroy()
  }

  async run(request: DesktopSignIn, parent: BrowserWindow): Promise<DesktopSignInResult | null> {
    const url = webUrl(request.url)
    if (!url) throw new Error('not a web address')
    if (this.#window) {
      this.#window.focus()
      return null
    }
    // Without `persist:` it is in memory; a new name each time, so nothing is carried over.
    const own = session.fromPartition(`sign-in-${++this.#count}`)
    this.#sessions.add(own)
    own.setPermissionRequestHandler((_contents, _permission, answer) => answer(false))
    own.setPermissionCheckHandler(() => false)
    own.setDevicePermissionHandler(() => false)
    own.on('will-download', (event) => event.preventDefault())
    if (process.platform !== 'darwin') own.setSpellCheckerEnabled(false)

    const window = new BrowserWindow({
      parent,
      width: 520,
      height: 720,
      autoHideMenuBar: true,
      title: url.host,
      webPreferences: { ...prefs, session: own },
    })
    this.#window = window
    this.#parent = parent
    // Whoever asked is gone: its window closed, or its page was loaded anew.
    const gone = () => this.cancel(parent)
    const page = parent.webContents
    parent.on('close', gone)
    page.on('did-navigate', gone)
    page.on('render-process-gone', gone)
    try {
      return await answer(window, own, url, request)
    } finally {
      parent.off('close', gone)
      page.off('did-navigate', gone)
      page.off('render-process-gone', gone)
      this.#window = null
      this.#parent = null
      if (!window.isDestroyed()) window.destroy()
      await own.clearStorageData().catch(() => undefined)
    }
  }
}

/** How long the site may take to answer. */
const ANSWER_MS = 30_000

const prefs = { sandbox: true, contextIsolation: true, nodeIntegration: false } as const

function webUrl(value: string, base?: URL): URL | null {
  const url = URL.parse(value, base)
  return url && (url.protocol === 'https:' || url.protocol === 'http:') ? url : null
}

/** Waits for the sign-in to be done, or the window to close. */
function answer(
  window: BrowserWindow,
  own: Session,
  site: URL,
  request: DesktopSignIn,
): Promise<DesktopSignInResult | null> {
  return new Promise((resolve) => {
    let done = false
    // `request` is on its way: what it makes must reach the page, even if the window goes.
    let sending = false
    const finish = (result: DesktopSignInResult | null) => {
      if (done) return
      done = true
      clearInterval(poll)
      resolve(result)
    }
    let poll: NodeJS.Timeout | undefined
    window.on('closed', () => {
      if (!sending) finish(null)
    })

    const redirected = (event: { preventDefault(): void }, to: string) => {
      if (!('redirect' in request) || !to.startsWith(request.redirect)) return
      event.preventDefault()
      finish({ url: to })
    }
    watch(window.webContents, redirected)

    if ('check' in request) {
      const call = (path: string, init?: RequestInit) => {
        const to = webUrl(path, site)
        if (!to || to.origin !== site.origin) throw new Error('another site')
        return own.fetch(to.href, { ...asked(), ...init })
      }
      let asking = false
      poll = setInterval(async () => {
        if (asking || window.isDestroyed()) return
        // Before the window is back on a site there is nothing to ask.
        const at = webUrl(window.webContents.getURL())
        if (!at) return
        asking = true
        try {
          if (at.origin !== site.origin) {
            // Signed in on another address of the same platform: http where it serves https, or
            // a school's own domain that leads elsewhere. Only an API answers JSON there.
            // Nothing is asked of a site without the platform's cookie: while the user types
            // their password this is the school's sign-in server, which must be left alone.
            const name = request.request.csrf?.cookie
            if (!name || !(await own.cookies.get({ url: at.href, name })).length) return
            const there = await own.fetch(new URL(request.check, at.origin).href, asked())
            const json = there.headers.get('content-type')?.includes('json')
            if (there.status === 200 && json) finish({ movedTo: at.origin })
            return
          }
          const signedIn = await call(request.check, { headers: { Accept: 'application/json' } })
          if (signedIn.status !== 200 || done || window.isDestroyed()) return
          clearInterval(poll)
          sending = true
          window.hide()
          // Made once: without an answer the sign-in ends, rather than asking again.
          finish(
            await send(own, site, call, request.request).catch(() => ({ status: 0, body: '' })),
          )
        } catch {
          // Offline for a moment, say: asked again.
        } finally {
          asking = false
        }
      }, 700)
    }

    void window.loadURL(site.href).catch((error: { code?: string }) => {
      // `ERR_ABORTED` is one page giving way to another, or the address taken back above.
      if (error.code !== 'ERR_ABORTED') finish({ unreachable: true })
    })
  })
}

/** How the site is asked, as the signed-in user. */
const asked = (): RequestInit => ({
  credentials: 'include',
  redirect: 'manual',
  signal: AbortSignal.timeout(ANSWER_MS),
})

type Request = Extract<DesktopSignIn, { check: string }>['request']

async function send(
  own: Session,
  site: URL,
  call: (path: string, init: RequestInit) => Promise<Response>,
  { path, body, fallback, csrf }: Request,
): Promise<DesktopSignInResult> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  }
  if (csrf) {
    const [cookie] = await own.cookies.get({ url: site.href, name: csrf.cookie })
    if (cookie) headers[csrf.header] = decodeURIComponent(cookie.value)
  }
  const post = (content: unknown) =>
    call(path, { method: 'POST', headers, body: JSON.stringify(content) })
  let response = await post(body)
  if (response.status === 400 && fallback !== undefined) response = await post(fallback)
  return { status: response.status, body: await response.text() }
}

/** The window and the ones it opens: web pages only, with the site's name in the title. */
function watch(
  contents: WebContents,
  redirected: (event: { preventDefault(): void }, url: string) => void,
): void {
  const named = () => {
    const host = URL.parse(contents.getURL())?.host
    if (host) BrowserWindow.fromWebContents(contents)?.setTitle(host)
  }
  // The title says which site is asking for the password, not what the page calls itself.
  contents.on('page-title-updated', (event) => {
    event.preventDefault()
    named()
  })
  contents.on('did-navigate', named)
  contents.on('will-redirect', (event) => redirected(event, event.url))
  contents.on('will-navigate', (event) => {
    redirected(event, event.url)
    if (!webUrl(event.url)) event.preventDefault()
  })
  contents.on('will-attach-webview', (event) => event.preventDefault())
  contents.setWindowOpenHandler(({ url }) =>
    webUrl(url)
      ? {
          action: 'allow',
          overrideBrowserWindowOptions: { autoHideMenuBar: true, webPreferences: { ...prefs } },
        }
      : { action: 'deny' },
  )
  contents.on('did-create-window', (child) => watch(child.webContents, redirected))
}
