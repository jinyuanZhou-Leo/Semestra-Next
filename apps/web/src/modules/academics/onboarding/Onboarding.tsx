import { academicsProgramListOptions } from '@semestra/api-client/react-query'
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import {
  CalendarRange,
  ChevronDown,
  Flag,
  GraduationCap,
  Languages,
  LogOut,
  type LucideIcon,
} from 'lucide-react'
import { AnimatePresence, MotionConfig, type Variants, motion } from 'motion/react'
import { Suspense, useEffect, useState } from 'react'
import { usePhone } from '@/app/device'
import { useExtensions } from '@/app/registry'
import { useMotionPreference } from '@/app/theme'
import { refetchUiPrefs, useUiPref } from '@/app/ui-pref'
import { SignOutDialog } from '@/modules/auth/components/SignOutDialog'
import { useAuth } from '@/modules/auth/useAuth'
import { focusOnMount } from '@/lib/focus'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/ui/dropdown-menu'
import { ONBOARDING_STEPS, type OnboardingNav, type OnboardingStep } from '../types'
import { FIRST_PROGRAM_KEY, firstRunOf, useProgress } from './progress'
import { DoneStep } from './DoneStep'
import { StepFrame } from './StepFrame'
import { ProgramStep, ProgramSummary, TermStep, TermSummary, WelcomeStep } from './steps'

const PROGRAM_STEP = 'program'
const TERM_STEP = 'term'
const DONE_STEP = 'done'

/** The host's own steps; other modules' steps (`academics.onboardingSteps`) go between them. */
const HOST_STEPS: readonly OnboardingStep[] = [
  {
    id: 'welcome',
    order: 0,
    icon: Languages,
    title: m.academics_onboarding_welcome_title,
    description: m.academics_onboarding_welcome_body,
    component: WelcomeStep,
  },
  {
    id: PROGRAM_STEP,
    order: 10,
    icon: GraduationCap,
    title: m.academics_onboarding_program_title,
    description: m.academics_onboarding_program_body,
    component: ProgramStep,
    summary: ProgramSummary,
  },
  {
    id: TERM_STEP,
    order: 500,
    icon: CalendarRange,
    title: m.academics_onboarding_term_title,
    description: m.academics_onboarding_term_body,
    component: TermStep,
    summary: TermSummary,
  },
]

type Heading = Pick<OnboardingStep, 'icon' | 'title' | 'description'>

/** The end, after every step; the tour it announces is a computer's. */
const done = (phone: boolean): Heading => ({
  icon: Flag,
  title: m.academics_onboarding_done_title,
  description: phone ? m.academics_onboarding_done_body_phone : m.academics_onboarding_done_body,
})

const SLIDE: Variants = {
  enter: (direction: number) => ({ opacity: 0, x: direction * 24 }),
  center: { opacity: 1, x: 0 },
  exit: (direction: number) => ({ opacity: 0, x: direction * -24 }),
}

/** The steps this server and browser offer, in order, and what they have set up so far. */
function useSteps(programId: string | undefined) {
  const extensions = useExtensions<OnboardingStep>(ONBOARDING_STEPS).filter(
    (step) => step.available?.() ?? true,
  )
  const reads = extensions.flatMap((step) =>
    (step.status?.queries(programId) ?? []).map((query) => ({ step: step.id, query })),
  )
  const results = useQueries({ queries: reads.map((read) => read.query) })
  const steps: OnboardingStep[] = [...HOST_STEPS]
  const provides = new Set<string>()
  for (const step of extensions) {
    const data = results.filter((_, i) => reads[i]?.step === step.id).map((result) => result.data)
    // Until its status is known (or when it can't be read) a step counts as offered.
    const status =
      step.status && data.every((d) => d !== undefined) ? step.status.read(data) : undefined
    if (status?.offered ?? true) steps.push(step)
    for (const key of status?.provides ?? []) provides.add(key)
  }
  return { steps: steps.toSorted((a, b) => a.order - b.order), provides }
}

/**
 * The account can be set up while this page stays put: a backup restored in the desktop app's
 * settings window, in another tab, or after the dialog was closed. The route's guard decides where
 * to go, but only a navigation runs it, so it is run again. With the marker read anew first:
 * another tab's first run makes a Program too. A query, so that a read that fails is retried, and
 * made again at the next refresh; until it succeeds nothing is concluded.
 */
function useLeaveWhenSetUp(setUp: boolean) {
  const router = useRouter()
  const queryClient = useQueryClient()
  const marker = useQuery({
    queryKey: ['onboarding-marker'],
    queryFn: () => refetchUiPrefs(queryClient, [FIRST_PROGRAM_KEY]).then(() => null),
    enabled: setUp,
    gcTime: 0,
  })
  const read = setUp && marker.isSuccess && !marker.isFetching
  useEffect(() => {
    if (read) void router.invalidate()
  }, [read, router])
}

/**
 * The first run (M02 §5.7): name, language and appearance → Program → the steps other modules add
 * (AI and the learning platform first, so the term wizard can use them) → first term →
 * notifications → done, then the tour. Every step can go back with what it was given kept, and
 * closing the tab carries on here next time (`progress.ts`).
 */
export function Onboarding() {
  const [progress, setProgress] = useProgress()
  const [firstProgram] = useUiPref<string | null>(FIRST_PROGRAM_KEY, null)
  const programs = useQuery(academicsProgramListOptions()).data?.items ?? []
  const firstRun = firstRunOf(programs, firstProgram)
  const programId = firstRun.state === 'under-way' ? firstRun.program?.id : undefined
  useLeaveWhenSetUp(firstRun.state === 'finished')
  // Which way the steps last moved; 0 until they have.
  const [direction, setDirection] = useState(0)
  // A step opened from the summary goes back to it.
  const [fromSummary, setFromSummary] = useState(false)
  const { steps, provides } = useSteps(programId)

  const ids = [...steps.map((step) => step.id), DONE_STEP]
  // A step no longer offered (it was on an earlier visit, or until its status was read): the next
  // one that is.
  const wanted = ids.includes(progress.step)
    ? progress.step
    : (steps.find((candidate) => candidate.order > (progress.order ?? 0))?.id ?? DONE_STEP)
  // Every step after the Program's belongs to it: without one, the Program step comes first.
  const index = programId
    ? ids.indexOf(wanted)
    : Math.min(ids.indexOf(wanted), ids.indexOf(PROGRAM_STEP))
  const step = steps[index]
  const end = done(usePhone())

  const goTo = (id: string) => {
    setDirection(ids.indexOf(id) < index ? -1 : 1)
    setFromSummary(false)
    setProgress({ step: id, order: steps.find((target) => target.id === id)?.order })
  }
  const open = (id: string) => {
    goTo(id)
    setFromSummary(true)
  }
  const nav: OnboardingNav = {
    back: fromSummary ? () => goTo(DONE_STEP) : index > 0 ? () => goTo(ids[index - 1]!) : undefined,
    next: () => goTo(fromSummary ? DONE_STEP : ids[Math.min(index + 1, ids.length - 1)]!),
    skip:
      !step || step.id === 'welcome' || step.id === PROGRAM_STEP
        ? undefined
        : step.id === TERM_STEP
          ? m.academics_onboarding_term_later()
          : m.academics_onboarding_skip(),
  }

  return (
    <div className="flex min-h-dvh flex-col">
      <Header steps={[...steps, { ...end, id: DONE_STEP }]} index={index} />
      <MotionConfig reducedMotion={useMotionPreference()}>
        <AnimatePresence mode="wait" initial={false} custom={direction}>
          <motion.main
            key={ids[index]}
            custom={direction}
            variants={SLIDE}
            initial="enter"
            animate="center"
            exit="exit"
            transition={{ duration: 0.18, ease: 'easeOut' }}
            className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-8 px-6 pt-10 pb-8"
          >
            <StepHeading {...(step ?? end)} moved={direction !== 0} />
            <Suspense fallback={<StepFrame nav={nav} reads={[]} />}>
              {step ? (
                // The welcome and Program steps come before there is a Program and don't read it.
                <step.component programId={programId ?? ''} nav={nav} provides={provides} />
              ) : (
                <DoneStep programId={programId!} nav={nav} steps={steps} onOpen={open} />
              )}
            </Suspense>
          </motion.main>
        </AnimatePresence>
      </MotionConfig>
    </div>
  )
}

/** Moving to a step focuses its heading: a screen reader reads it, and Tab goes on from there. */
function StepHeading({ icon: Icon, title, description, moved }: Heading & { moved: boolean }) {
  return (
    <div className="flex flex-col items-center gap-3 text-center">
      <div className="flex size-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">
        <Icon aria-hidden className="size-6" />
      </div>
      <h1
        tabIndex={-1}
        ref={moved ? focusOnMount : undefined}
        className="font-heading text-2xl font-semibold tracking-tight outline-none"
      >
        {title()}
      </h1>
      <p className="max-w-md text-muted-foreground">{description()}</p>
    </div>
  )
}

/** The logo, how far the steps are, and the account. */
function Header({
  steps,
  index,
}: {
  steps: readonly { id: string; icon: LucideIcon; title: OnboardingStep['title'] }[]
  index: number
}) {
  const { user } = useAuth()
  const [signingOut, setSigningOut] = useState(false)
  return (
    // Equal columns beside the progress keep it over the middle of the step; a phone has no room
    // for them, only for the name.
    <header
      data-window-bar
      className="grid h-14 shrink-0 grid-cols-[auto_1fr_minmax(0,8rem)] md:grid-cols-[1fr_minmax(0,36rem)_1fr] items-center gap-4 px-6 app-window:pr-[calc(1.5rem+var(--titlebar-right))] app-window:pl-[max(1.5rem,var(--titlebar-x,0px))]"
    >
      <GraduationCap aria-hidden className="size-5 shrink-0 text-primary" />
      <ol
        aria-label={m.academics_onboarding_progress({ current: index + 1, total: steps.length })}
        className="flex gap-1.5"
      >
        {steps.map((s, i) => (
          <li
            key={s.id}
            aria-current={i === index ? 'step' : undefined}
            className="h-1 flex-1 overflow-hidden rounded-full bg-muted"
          >
            <span className="sr-only">{s.title()}</span>
            <span
              aria-hidden
              className={cn(
                'block h-full origin-left rounded-full bg-primary transition-transform duration-300 ease-out motion-reduce:transition-none',
                i <= index ? 'scale-x-100' : 'scale-x-0',
              )}
            />
          </li>
        ))}
      </ol>
      {/* The desktop app's only account: nobody to sign out as. */}
      {user?.signs_in === false ? null : (
        <div className="flex min-w-0 justify-end">
          <DropdownMenu>
            <DropdownMenuTrigger
              render={<Button variant="ghost" size="sm" className="max-w-full" />}
              data-testid="signed-in-as"
              aria-label={m.home_signed_in_as({ name: user?.display_name ?? '' })}
            >
              <span className="truncate">{user?.display_name}</span>
              <ChevronDown aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem variant="destructive" onClick={() => setSigningOut(true)}>
                <LogOut aria-hidden />
                {m.home_sign_out()}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <SignOutDialog open={signingOut} onOpenChange={setSigningOut} />
        </div>
      )}
    </header>
  )
}
