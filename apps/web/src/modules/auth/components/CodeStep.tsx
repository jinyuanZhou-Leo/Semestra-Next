import { REGEXP_ONLY_DIGITS } from 'input-otp'
import type { ComponentProps, ReactNode } from 'react'
import { errorMessage } from '@/lib/errors'
import { focusOnMount } from '@/lib/focus'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { FieldError } from '@/ui/field'
import { InputOTP, InputOTPGroup, InputOTPSlot } from '@/ui/input-otp'
import { useCountdown } from './useCountdown'

/** The six boxes a mailed code is typed into; `onComplete` fires when the last digit is in. */
export function CodeInput({
  code,
  onCodeChange,
  onComplete,
  verifying,
  invalid,
  autoFocus = true,
  containerClassName = 'justify-center',
}: {
  code: string
  onCodeChange: (code: string) => void
  onComplete: (code: string) => void
  verifying: boolean
  invalid: boolean
  /** Focus the boxes when they appear. */
  autoFocus?: boolean
  containerClassName?: string
}) {
  return (
    <InputOTP
      maxLength={6}
      pattern={REGEXP_ONLY_DIGITS}
      value={code}
      onChange={onCodeChange}
      onComplete={onComplete}
      disabled={verifying}
      ref={autoFocus ? focusOnMount : undefined}
      aria-label={m.auth_code_label()}
      containerClassName={containerClassName}
    >
      <InputOTPGroup>
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <InputOTPSlot key={i} index={i} aria-invalid={invalid || undefined} />
        ))}
      </InputOTPGroup>
    </InputOTP>
  )
}

/** "Resend code", disabled with a countdown while the server's cooldown runs. */
export function ResendButton({
  resendAt,
  resending,
  onResend,
  ...style
}: {
  /** When the next code may be requested (epoch ms). */
  resendAt: number
  resending: boolean
  onResend: () => void
} & Pick<ComponentProps<typeof Button>, 'variant' | 'size' | 'className'>) {
  const resendIn = useCountdown(resendAt)
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      {...style}
      disabled={resendIn > 0 || resending}
      onClick={onResend}
    >
      {resendIn > 0 ? m.auth_code_resend_in({ seconds: resendIn }) : m.auth_code_resend()}
    </Button>
  )
}

/** The line under the boxes: "checking" while a code is being checked, else the error. */
export function CodeStatus({ verifying, error }: { verifying: boolean; error: unknown }) {
  return verifying ? (
    <p className="text-sm text-muted-foreground">{m.auth_code_verifying()}</p>
  ) : (
    <FieldError>{error ? errorMessage(error) : null}</FieldError>
  )
}

/**
 * The step where a six-digit code mailed to the user is typed in: the boxes, one line for
 * "checking" or the error, and a resend button that waits out the server's cooldown. Sign-in,
 * password reset and email change use this; the re-verify bar (`ReauthGate`) has a layout of its
 * own and uses the same parts.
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
  resendAt: number
  resending: boolean
  onResend: () => void
  /** Further actions under the resend button (other email, cancel, back). */
  children?: ReactNode
}) {
  return (
    <div className="space-y-4">
      <CodeInput
        code={code}
        onCodeChange={onCodeChange}
        onComplete={onComplete}
        verifying={verifying}
        invalid={Boolean(error)}
      />
      <div aria-live="polite" className="min-h-5 text-center">
        <CodeStatus verifying={verifying} error={error} />
      </div>
      <div className="flex flex-col items-center gap-1">
        <ResendButton resendAt={resendAt} resending={resending} onResend={onResend} />
        {children}
      </div>
    </div>
  )
}
