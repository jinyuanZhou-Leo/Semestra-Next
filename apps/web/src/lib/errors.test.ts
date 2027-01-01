import { expect, test, vi } from 'vitest'
import { ApiError } from '@/app/api'
import { m } from '@/paraglide/messages'
import { errorMessages } from './message-groups/errors.gen'
import { errorMessage, errorText, loadSignedInErrors } from './errors'

// The sign-in page bundles only the errors it can show; the rest load once signed in
// (`loadSignedInErrors`, with the module registry). This file never loads them first.
test('an error on the sign-in page is translated before the signed-in errors load', async () => {
  expect(errorMessage(new ApiError('auth.invalid_credentials', {}, 401))).toBe(
    m.error_auth_invalid_credentials(),
  )
  expect(errorMessage(new ApiError('common.rate_limited', { retry_after_seconds: 30 }, 429))).toBe(
    m.error_common_rate_limited({ retry_after_seconds: 30 }),
  )
  // A request that never reached the server.
  expect(errorMessage(new TypeError('Failed to fetch'))).toBe(m.error_network())
  // A signed-in page's error reads as unknown until they load, then as itself. Shown that early
  // it would always read as unknown, so development says so (Bombadil fails on console errors).
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  expect(errorText('lms.unreachable')).toBe(m.error_unknown())
  expect(consoleError).toHaveBeenCalledOnce()
  expect(consoleError.mock.calls[0]?.[0]).toContain('"lms.unreachable"')
  await loadSignedInErrors()
  expect(errorText('lms.unreachable')).toBe(m.error_lms_unreachable())
  expect(errorText('auth.invalid_credentials')).toBe(m.error_auth_invalid_credentials())
  // Once they have loaded, a code without text is simply unknown.
  expect(errorText('nothing.like_it')).toBe(m.error_unknown())
  expect(consoleError).toHaveBeenCalledOnce()
  consoleError.mockRestore()
})

// Some places keep only the code of what failed (a routine's run, a step of Sem's, a provider
// check), and a few texts name a value the code alone doesn't carry.
test('an error shown from its code alone never reads "undefined"', async () => {
  await loadSignedInErrors()
  const codes = Object.keys(errorMessages).map((key) => key.slice('error_'.length))
  // The key joins a code's dots with underscores, and both spellings find the same text.
  expect(codes.filter((code) => errorText(code).includes('undefined'))).toEqual([])
  expect(errorText('ai.model_not_found')).toBe(m.error_ai_model_not_found_unnamed())
})
