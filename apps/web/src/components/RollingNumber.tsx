import { Calligraph } from 'calligraph'
import { MotionConfig } from 'motion/react'
import { useMotionPreference } from '@/app/theme'

/** The rolling digits of `AnimatedNumber`, loaded on first use with calligraph and motion. */
export default function RollingNumber({
  text,
  className,
  initial,
  variant = 'number',
}: {
  text: string
  className?: string
  /** Roll in on mount (not when taking over from the plain figure shown while loading). */
  initial: boolean
  /** `number` rolls digits; `text` slides changed characters in and out. */
  variant?: 'number' | 'text'
}) {
  const reducedMotion = useMotionPreference()
  // Calligraph hides its digits from assistive technology, so the value is also in plain text.
  return (
    <span className={className}>
      <span className="sr-only">{text}</span>
      <span aria-hidden="true">
        <MotionConfig reducedMotion={reducedMotion}>
          <Calligraph variant={variant} animation="smooth" initial={initial} autoSize={false}>
            {text}
          </Calligraph>
        </MotionConfig>
      </span>
    </span>
  )
}
