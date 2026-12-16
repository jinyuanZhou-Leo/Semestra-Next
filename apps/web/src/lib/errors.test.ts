import { expect, test } from 'vitest'
import { ApiError } from '@/app/api'
import { m } from '@/paraglide/messages'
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
  // A signed-in page's error reads as unknown until they load, then as itself.
  expect(errorText('lms.unreachable')).toBe(m.error_unknown())
  await loadSignedInErrors()
  expect(errorText('lms.unreachable')).toBe(m.error_lms_unreachable())
  expect(errorText('auth.invalid_credentials')).toBe(m.error_auth_invalid_credentials())
})
