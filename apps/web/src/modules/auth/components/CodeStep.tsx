import { REGEXP_ONLY_DIGITS } from 'input-otp'
import type { ReactNode } from 'react'
import { errorMessage } from '@/lib/errors'
import { focusOnMount } from '@/lib/focus'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { FieldError } from '@/ui/field'
import { InputOTP, InputOTPGroup, InputOTPSlot } from '@/ui/input-otp'
import { useCountdown } from './useCountdown'

/**
 * The step where a six-digit code mailed to the user is typed in: the code boxes, one line for
 * "checking" or the error, and a resend button that waits out the server's cooldown.
 * Every sign-in and account flow that mails a code uses this, so they all resend the same way.
 */
export function CodeStep({
  code,
  onCodeChange,
  onComplete,
  verifying,
  error,
  resendAt,
  resending,
  onResend,
  children,
}: {
  code: string
  onCodeChange: (code: string) => void
  onComplete: (code: string) => void
  verifying: boolean
  /** Why the last check or resend failed. */
  error: unknown
  /** When the next code may be requested (epoch ms). */
  resendAt: number
  resending: boolean
  onResend: () => void
  /** Further actions under the resend button (other email, cancel, back). */
  children?: ReactNode
}) {
  const resendIn = useCountdown(resendAt)
  return (
    <div className="space-y-4">
      <InputOTP
        maxLength={6}
        pattern={REGEXP_ONLY_DIGITS}
        value={code}
        onChange={onCodeChange}
        onComplete={onComplete}
        disabled={verifying}
        ref={focusOnMount}
        aria-label={m.auth_code_label()}
        containerClassName="justify-center"
      >
        <InputOTPGroup>
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <InputOTPSlot key={i} index={i} aria-invalid={error ? true : undefined} />
          ))}
        </InputOTPGroup>
      </InputOTP>
      <div aria-live="polite" className="min-h-5 text-center">
        {verifying ? (
          <p className="text-sm text-muted-foreground">{m.auth_code_verifying()}</p>
        ) : (
          <FieldError>{error ? errorMessage(error) : null}</FieldError>
        )}
      </div>
      <div className="flex flex-col items-center gap-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={resendIn > 0 || resending}
          onClick={onResend}
        >
          {resendIn > 0 ? m.auth_code_resend_in({ seconds: resendIn }) : m.auth_code_resend()}
        </Button>
        {children}
      </div>
    </div>
  )
}
