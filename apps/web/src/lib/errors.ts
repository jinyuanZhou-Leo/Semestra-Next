import { toast } from 'sonner'
import { toApiError } from '@/app/api'
import { signInErrorMessages } from './message-groups/sign-in-errors.gen'

type Messages = typeof signInErrorMessages

// The sign-in page bundles only the errors it can show (`scripts/message-groups.mjs`); every
// other error is a signed-in page's and loads with the module registry (`app/load-registry.ts`).
// Until then such a code reads as `error_unknown`.
let signedInErrorMessages: Messages | undefined

/** Loads the errors of the signed-in pages; `loadRegistry` waits for it. */
export async function loadSignedInErrors(): Promise<void> {
  signedInErrorMessages = (await import('./message-groups/errors.gen')).errorMessages
}

/** The translated text of an error code, or undefined for a code without one. */
export function knownErrorText(code: string, params: Record<string, unknown> = {}) {
  const key = `error_${code.replaceAll('.', '_')}`
  const find = (name: string) => signInErrorMessages[name] ?? signedInErrorMessages?.[name]
  const text = find(key)
  if (!text) return undefined
  // Some places keep only the code of what failed (a routine's run, a provider's check). A text
  // that names a value it wasn't given would read "undefined": use its wording without the value
  // (`error_<code>_unnamed`), or say no more than that it failed.
  let missing = false
  const values = new Proxy(params, {
    get: (given, name) => {
      if (typeof name === 'string' && !(name in given)) missing = true
      return Reflect.get(given, name) as unknown
    },
  })
  const filled = text(values)
  return missing ? (find(`${key}_unnamed`) ?? signInErrorMessages.error_unknown)?.(params) : filled
}

function translateCode(code: string, params: Record<string, unknown>): string {
  const text = knownErrorText(code, params)
  if (text !== undefined) return text
  // Shown before the signed-in errors load, a code the sign-in page lacks would always read as
  // unknown: it belongs in `SIGN_IN_ERRORS` (`scripts/message-groups.mjs`), or, when it already
  // matches a sign-in prefix there, it lacks its `error_<code>` message. Said in development,
  // where the console and Bombadil's no-console-error property see it.
  if (import.meta.env.DEV && signedInErrorMessages === undefined)
    console.error(
      `Error code "${code}" shown before the signed-in errors loaded (lib/errors.ts): add it to SIGN_IN_ERRORS in scripts/message-groups.mjs or add its error_ message.`,
    )
  return signInErrorMessages.error_unknown?.(params) ?? 'Error'
}

/**
 * Translated, user-facing text for any error thrown by the API client. A `reason` param that is
 * itself an error code (e.g. `ai.provider_check_failed` → `ai.invalid_key`) is translated too.
 */
export function errorMessage(err: unknown): string {
  const apiError = toApiError(err)
  const params = { ...apiError.params }
  if (typeof params.reason === 'string' && params.reason.includes('.')) {
    params.reason = translateCode(params.reason, {})
  }
  return translateCode(apiError.code, params)
}

export function errorCode(err: unknown): string {
  return toApiError(err).code
}

export function toastError(err: unknown) {
  toast.error(errorMessage(err))
}

/** The text of an error code stored with something that failed (a routine's run). */
export function errorText(code: string): string {
  return translateCode(code, {})
}
