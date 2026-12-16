import { toast } from 'sonner'
import { toApiError } from '@/app/api'
import { signInErrorMessages } from './message-groups/sign-in-errors.gen'

type Messages = typeof signInErrorMessages

// The sign-in page bundles only the errors it can show (`scripts/message-groups.mjs`); every
// other error is a signed-in page's and loads with the module registry (`app/load-registry.ts`).
// Until then such a code reads as `error_unknown`.
let signedInErrorMessages: Messages = {}

/** Loads the errors of the signed-in pages; `loadRegistry` waits for it. */
export async function loadSignedInErrors(): Promise<void> {
  signedInErrorMessages = (await import('./message-groups/errors.gen')).errorMessages
}

/** The translated text of an error code, or undefined for a code without one. */
export function knownErrorText(code: string, params: Record<string, unknown> = {}) {
  const key = `error_${code.replaceAll('.', '_')}`
  return (signInErrorMessages[key] ?? signedInErrorMessages[key])?.(params)
}

function translateCode(code: string, params: Record<string, unknown>): string {
  return knownErrorText(code, params) ?? signInErrorMessages.error_unknown?.(params) ?? 'Error'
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
