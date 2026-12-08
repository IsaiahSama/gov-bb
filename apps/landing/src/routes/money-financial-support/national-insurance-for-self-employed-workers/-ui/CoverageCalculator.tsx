import { Button, ErrorSummary, Link } from '@govtech-bb/react'
import type { ErrorSummaryItem } from '@govtech-bb/react'
import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent, ReactNode, RefObject } from 'react'
import { trackEvent } from '@/lib/analytics'
import { money as formatBbd } from '@/lib/money'
import {
  estimateBenefits,
  monthlyAverage,
  suggestedContributions,
  Tier,
} from '../-lib/compute'
import type { EarningsInputs, NisRates } from '../-lib/compute'

type Screen = 'hero' | 'benefits' | 'income' | 'plan' | 'result' | 'next-steps'

// This service shows all amounts in Barbados dollars, prefixed "BDS $".
const money = (n: number) => `BDS ${formatBbd(n)}`

const SERVICE_CAPTION = 'NIS for self-employed and gig workers'
// The same NIS registration page the service page's "Register as self-employed"
// links to, so both routes into registration land in one place.
const REGISTER_HREF = 'https://www.nis.gov.bb/self-employment-registration/'

// The prototype's soft card shadow (no design token for it).
const CARD =
  'rounded-2xl border border-grey-20 bg-white-00 shadow-[0_1px_2px_rgba(0,22,74,0.04),0_4px_14px_rgba(0,22,74,0.06)]'

function PerWeek({ weekly }: { weekly: number }) {
  return (
    <>
      <strong className="tabular-nums">{money(weekly)}</strong> a week{' '}
      <span className="text-grey-70">
        (about {money((weekly * 52) / 12)}/month)
      </span>
    </>
  )
}

/* ── Icons: the prototype's Lucide paths, rendered inline (decorative) ── */
const ICONS: Record<string, string> = {
  shield:
    '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>',
  sickness:
    '<path d="M2 9.5a5.5 5.5 0 0 1 9.591-3.676.56.56 0 0 0 .818 0A5.49 5.49 0 0 1 22 9.5c0 2.29-1.5 4-3 5.5l-5.492 5.313a2 2 0 0 1-3 .019L5 15c-1.5-1.5-3-3.2-3-5.5"/><path d="M3.22 13H9.5l.5-1 2 4.5 2-7 1.5 3.5h5.27"/>',
  maternity:
    '<path d="M10 16c.5.3 1.2.5 2 .5s1.5-.2 2-.5"/><path d="M15 12h.01"/><path d="M19.38 6.813A9 9 0 0 1 20.8 10.2a2 2 0 0 1 0 3.6 9 9 0 0 1-17.6 0 2 2 0 0 1 0-3.6A9 9 0 0 1 12 3c2 0 3.5 1.1 3.5 2.5s-.9 2.5-2 2.5c-.8 0-1.5-.4-1.5-1"/><path d="M9 12h.01"/>',
  paternity:
    '<path d="M18 21a8 8 0 0 0-16 0"/><circle cx="10" cy="8" r="5"/><path d="M22 20c0-3.37-2-6.5-4-8a5 5 0 0 0-.45-8.3"/>',
  invalidity:
    '<circle cx="16" cy="4" r="1"/><path d="m18 19 1-7-6 1"/><path d="m5 8 3-3 5.5 3-2.36 3.5"/><path d="M4.24 14.5a5 5 0 0 0 6.88 6"/><path d="M13.76 17.5a5 5 0 0 0-6.88-6"/>',
  survivors:
    '<path d="M19.414 14.414C21 12.828 22 11.5 22 9.5a5.5 5.5 0 0 0-9.591-3.676.6.6 0 0 1-.818.001A5.5 5.5 0 0 0 2 9.5c0 2.3 1.5 4 3 5.5l5.535 5.362a2 2 0 0 0 2.879.052 2.12 2.12 0 0 0-.004-3 2.124 2.124 0 1 0 3-3 2.124 2.124 0 0 0 3.004 0 2 2 0 0 0 0-2.828l-1.881-1.882a2.41 2.41 0 0 0-3.409 0l-1.71 1.71a2 2 0 0 1-2.828 0 2 2 0 0 1 0-2.828l2.823-2.762"/>',
  pension:
    '<path d="M11 17h3v2a1 1 0 0 0 1 1h2a1 1 0 0 0 1-1v-3a3.16 3.16 0 0 0 2-2h1a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1h-1a5 5 0 0 0-2-4V3a4 4 0 0 0-3.2 1.6l-.3.4H11a6 6 0 0 0-6 6v1a5 5 0 0 0 2 4v3a1 1 0 0 0 1 1h2a1 1 0 0 0 1-1z"/><path d="M16 10h.01"/><path d="M2 8v1a2 2 0 0 0 2 2h1"/>',
  card: '<rect width="20" height="14" x="2" y="5" rx="2"/><line x1="2" x2="22" y1="10" y2="10"/>',
  phone:
    '<path d="M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384"/>',
  arrowRight: '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  lock: '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
}

function Icon({
  name,
  className,
  strokeWidth = 1.75,
}: {
  name: string
  className?: string
  strokeWidth?: number
}) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      dangerouslySetInnerHTML={{ __html: ICONS[name] ?? '' }}
      fill="none"
      focusable="false"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={strokeWidth}
      viewBox="0 0 24 24"
    />
  )
}

type Tone = 'teal' | 'pink' | 'blue' | 'purple' | 'yellow' | 'green'
// `borderStrong` is the full-strength edge, used for a selected card; `border`
// is the resting tint.
const TONE: Record<
  Tone,
  {
    bg: string
    text: string
    border: string
    borderStrong: string
    fill: string
  }
> = {
  teal: {
    bg: 'bg-teal-10',
    text: 'text-teal-80',
    border: 'border-teal-20',
    borderStrong: 'border-teal-80',
    fill: 'bg-teal-80',
  },
  pink: {
    bg: 'bg-pink-10',
    text: 'text-pink-80',
    border: 'border-pink-20',
    borderStrong: 'border-pink-80',
    fill: 'bg-pink-80',
  },
  blue: {
    bg: 'bg-blue-10',
    text: 'text-blue-40',
    border: 'border-blue-20',
    borderStrong: 'border-blue-40',
    fill: 'bg-blue-40',
  },
  purple: {
    bg: 'bg-purple-10',
    text: 'text-purple-80',
    border: 'border-purple-20',
    borderStrong: 'border-purple-80',
    fill: 'bg-purple-80',
  },
  yellow: {
    bg: 'bg-yellow-10',
    text: 'text-yellow-80',
    border: 'border-yellow-20',
    borderStrong: 'border-yellow-80',
    fill: 'bg-yellow-80',
  },
  green: {
    bg: 'bg-green-10',
    text: 'text-green-80',
    border: 'border-green-20',
    borderStrong: 'border-green-80',
    fill: 'bg-green-80',
  },
}

/* ── Shared bits ────────────────────────────────────────────────────── */

// Roving-tabindex + arrow-key behaviour for the custom `role="radio"` groups,
// mirroring the design system's RadioGroup: one tab stop (the selected option,
// or the first when none is chosen), and Arrow/Home/End move focus and select.
function rovingRadioProps<T>(
  items: Array<T>,
  domId: (item: T) => string,
  selectedIndex: number,
  onSelect: (index: number) => void,
): Array<{ tabIndex: number; onKeyDown: (e: KeyboardEvent) => void }> {
  const tabStop = selectedIndex === -1 ? 0 : selectedIndex
  return items.map((_, idx) => ({
    tabIndex: idx === tabStop ? 0 : -1,
    onKeyDown: (e: KeyboardEvent) => {
      const n = items.length
      let next: number | null = null
      if (e.key === 'ArrowDown' || e.key === 'ArrowRight') next = (idx + 1) % n
      else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft')
        next = (idx - 1 + n) % n
      else if (e.key === 'Home') next = 0
      else if (e.key === 'End') next = n - 1
      if (next === null) return
      e.preventDefault()
      onSelect(next)
      document.getElementById(domId(items[next]))?.focus()
    },
  }))
}

function ServiceCaption() {
  return (
    <p className="mb-2 border-blue-20 border-l-4 py-2 pl-4 text-body-sm text-grey-70">
      {SERVICE_CAPTION}
    </p>
  )
}

function IconCircle({
  name,
  tone,
  tint,
}: {
  name: string
  tone: Tone
  tint?: boolean
}) {
  return (
    <span
      className={`inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full ${
        tint ? TONE[tone].bg : 'bg-white-00'
      } ${TONE[tone].text}`}
    >
      <Icon className="h-6 w-6" name={name} />
    </span>
  )
}

/** The calculator, working from `rates`: api_v2's `nis-rates`, or `NIS` (#4072). */
export function CoverageCalculator({ rates }: { rates: NisRates }) {
  const [screen, setScreen] = useState<Screen>('hero')

  const [earningsVary, setEarningsVary] = useState<'yes' | 'no' | ''>('')
  const [usualMonth, setUsualMonth] = useState('')
  const [goodMonth, setGoodMonth] = useState('')
  const [slowMonth, setSlowMonth] = useState('')
  const [goodMonths, setGoodMonths] = useState('')
  const [errors, setErrors] = useState<{
    earningsVary?: string
    usualMonth?: string
    goodMonth?: string
    slowMonth?: string
    goodMonths?: string
  }>({})
  const [tier, setTier] = useState<Tier | ''>('')
  const [tierError, setTierError] = useState('')

  const topRef = useRef<HTMLDivElement>(null)
  const incomeErrorRef = useRef<HTMLDivElement>(null)
  const planErrorRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (typeof window !== 'undefined') window.scrollTo({ top: 0 })
    topRef.current?.focus()
  }, [screen])

  // One step view per screen shown: the ref survives StrictMode's second
  // effect run.
  const viewedScreen = useRef<Screen | null>(null)
  useEffect(() => {
    if (viewedScreen.current === screen) return
    viewedScreen.current = screen
    trackEvent('tool-step-view', { tool: 'nis-self-employed', step: screen })
  }, [screen])

  // Move focus to (and scroll to) an error summary when validation fails on a
  // step that stays on the same screen — mirrors the sibling calculators.
  const focusErrorSummary = (ref: RefObject<HTMLDivElement | null>) => {
    if (typeof window === 'undefined') return
    window.requestAnimationFrame(() => {
      ref.current?.focus()
      ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    })
  }

  const go = (next: Screen) => setScreen(next)

  const usualMonthNum = Number.parseFloat(usualMonth.replace(/,/g, '').trim())
  const goodMonthNum = Number.parseFloat(goodMonth.replace(/,/g, '').trim())
  const slowMonthNum = Number.parseFloat(slowMonth.replace(/,/g, '').trim())
  const goodMonthsNum = Number.parseInt(goodMonths.trim(), 10)

  // When earnings don't change, the same monthly figure stands in for the busy
  // and slow month across all 12 months.
  const earnings: EarningsInputs =
    earningsVary === 'no'
      ? {
          goodMonth: Number.isFinite(usualMonthNum) ? usualMonthNum : 0,
          slowMonth: Number.isFinite(usualMonthNum) ? usualMonthNum : 0,
          goodMonthsPerYear: 12,
        }
      : {
          goodMonth: Number.isFinite(goodMonthNum) ? goodMonthNum : 0,
          slowMonth: Number.isFinite(slowMonthNum) ? slowMonthNum : 0,
          goodMonthsPerYear: Number.isFinite(goodMonthsNum) ? goodMonthsNum : 0,
        }

  function submitIncome() {
    const next: typeof errors = {}
    if (earningsVary === '') {
      next.earningsVary = 'Select whether your earnings change during the year'
    } else if (earningsVary === 'no') {
      if (!usualMonth.trim())
        next.usualMonth = 'Enter how much you usually earn each month'
      else if (!Number.isFinite(usualMonthNum) || usualMonthNum <= 0)
        next.usualMonth = 'Monthly earnings must be an amount greater than 0'
    } else {
      if (!goodMonth.trim())
        next.goodMonth = 'Enter your earnings in a busy month'
      else if (!Number.isFinite(goodMonthNum) || goodMonthNum <= 0)
        next.goodMonth = 'Busy month earnings must be an amount greater than 0'
      if (!slowMonth.trim())
        next.slowMonth = 'Enter your earnings in a slow month'
      else if (!Number.isFinite(slowMonthNum) || slowMonthNum < 0)
        next.slowMonth = 'Slow month earnings must be 0 or more'
      if (!goodMonths.trim())
        next.goodMonths = 'Enter how many busy months you have in a year'
      else if (
        !/^\d+$/.test(goodMonths.trim()) ||
        goodMonthsNum < 1 ||
        goodMonthsNum > 12
      )
        next.goodMonths = 'Enter a whole number of busy months from 1 to 12'
    }
    setErrors(next)
    if (Object.keys(next).length === 0) {
      setTierError('')
      go('plan')
    } else {
      // "required" when a field with an error was left empty, else "format".
      // Never the earnings themselves.
      const values = {
        earningsVary,
        usualMonth,
        goodMonth,
        slowMonth,
        goodMonths,
      }
      const missing = (Object.keys(next) as Array<keyof typeof next>).some(
        (field) => !values[field].trim(),
      )
      trackEvent('tool-error', {
        tool: 'nis-self-employed',
        step: 'income',
        error: missing ? 'required' : 'format',
      })
      focusErrorSummary(incomeErrorRef)
    }
  }

  // Switching the branch clears the fields the other branch used, so no stale
  // earnings carry into the estimate, and clears any income validation errors.
  function chooseEarningsVary(value: 'yes' | 'no') {
    setEarningsVary(value)
    if (value === 'no') {
      setGoodMonth('')
      setSlowMonth('')
      setGoodMonths('')
    } else {
      setUsualMonth('')
    }
    setErrors({})
  }

  function restart() {
    setEarningsVary('')
    setUsualMonth('')
    setGoodMonth('')
    setSlowMonth('')
    setGoodMonths('')
    setErrors({})
    setTier('')
    setTierError('')
    go('hero')
  }

  return (
    <div className="container pt-4 pb-10 lg:py-8">
      <article
        className="mx-auto w-full max-w-3xl outline-none"
        ref={topRef}
        tabIndex={-1}
      >
        {screen === 'hero' && (
          <Hero
            onBenefits={() => go('benefits')}
            onStart={() => go('income')}
          />
        )}

        {screen === 'benefits' && <BenefitsQuick onBack={() => go('hero')} />}

        {screen === 'income' && (
          <IncomeStep
            earningsVary={earningsVary}
            errorRef={incomeErrorRef}
            errors={errors}
            goodMonth={goodMonth}
            goodMonths={goodMonths}
            onBack={() => go('hero')}
            onContinue={submitIncome}
            onEarningsVaryChange={chooseEarningsVary}
            rates={rates}
            setGoodMonth={setGoodMonth}
            setGoodMonths={setGoodMonths}
            setSlowMonth={setSlowMonth}
            setUsualMonth={setUsualMonth}
            slowMonth={slowMonth}
            usualMonth={usualMonth}
          />
        )}

        {screen === 'plan' && (
          <PlanStep
            earnings={earnings}
            error={tierError}
            errorRef={planErrorRef}
            onBack={() => go('income')}
            onContinue={() => {
              if (!tier) {
                setTierError('Select an amount to compare')
                trackEvent('tool-error', {
                  tool: 'nis-self-employed',
                  step: 'plan',
                  error: 'required',
                })
                focusErrorSummary(planErrorRef)
                return
              }
              setTierError('')
              // The plan code only, never the earnings or an amount.
              trackEvent('tool-result', {
                tool: 'nis-self-employed',
                outcome: 'estimated',
                plan: tier,
              })
              go('result')
            }}
            rates={rates}
            setTier={(t) => {
              setTier(t)
              setTierError('')
            }}
            tier={tier}
          />
        )}

        {screen === 'result' && tier && (
          <ResultStep
            earnings={earnings}
            onBack={() => go('plan')}
            onNext={() => go('next-steps')}
            rates={rates}
            tier={tier}
          />
        )}

        {screen === 'next-steps' && (
          <NextSteps onBack={() => go('result')} onRestart={restart} />
        )}
      </article>
    </div>
  )
}

/* ── Screen: hero ───────────────────────────────────────────────────── */
const HELPS: Array<[string, string]> = [
  ['sickness', 'Money to live on if you get sick'],
  ['maternity', 'Income when you have a baby'],
  ['invalidity', 'Support if a long illness stops you working'],
  ['pension', 'A pension when you retire'],
  ['survivors', 'Help for your family if something happens'],
]

function Hero({
  onBenefits,
  onStart,
}: {
  onBenefits: () => void
  onStart: () => void
}) {
  return (
    <div>
      <div
        className="-mx-4 -mt-4 rounded-b-3xl px-4 pt-6 pb-8 sm:mx-0 sm:mt-0 sm:rounded-3xl sm:px-6 sm:pt-4"
        style={{
          backgroundImage:
            'radial-gradient(circle at 20% 20%, rgba(48,192,200,0.18), transparent 40%), radial-gradient(circle at 80% 0%, rgba(255,199,38,0.22), transparent 40%)',
        }}
      >
        <span className="mb-4 inline-flex items-center gap-2 rounded-full bg-teal-10 px-3 py-1.5 font-medium text-[0.95rem] text-teal-80">
          <Icon className="h-4 w-4" name="shield" />
          From National Insurance (NIS)
        </span>
        <h1 className="mb-4 font-bold text-[2.75rem] text-black-00 leading-[1.1] tracking-tight sm:text-[3.5rem]">
          Estimate how much National Insurance to pay
        </h1>
        <p className="mb-6 text-[1.125rem] text-grey-70">
          Answer a few questions about what you earn to compare payment amounts.
        </p>
        <div className="flex flex-col items-stretch gap-3 [&_button]:w-full [&_button]:justify-center">
          <Button onClick={onStart} type="button">
            Estimate my contributions
          </Button>
          <Button onClick={onBenefits} type="button" variant="secondary">
            See the benefits you may get
          </Button>
          <Link
            className="justify-center py-2 text-center"
            external
            href={REGISTER_HREF}
            onClick={() =>
              trackEvent('tool-action', {
                tool: 'nis-self-employed',
                action: 'register',
              })
            }
          >
            I&rsquo;m ready to register for NIS
          </Link>
        </div>
      </div>

      <div className="mt-10">
        <h2 className="mb-3 font-bold text-body-lg text-black-00">
          What is NIS, simply?
        </h2>
        <p className="mb-4 text-[1.125rem] text-grey-70">
          NIS stands for{' '}
          <strong className="text-black-00">National Insurance</strong>. Think
          of it as a safety net you build up bit by bit. You put in a small
          amount when you earn. It&rsquo;s there when you need it: when
          you&rsquo;re sick, when you have a baby, when you retire.
        </p>
        <p className="mb-6 text-[1.125rem] text-grey-70">
          Self-employed Bajans can join too. You choose how much you put in:{' '}
          <strong className="text-black-00">
            more in busy months, less in slow ones
          </strong>
          . It&rsquo;s voluntary, and what matters is your total over the year.
        </p>

        <div className="mb-6 rounded-2xl border border-blue-10 bg-blue-10/40 p-5">
          <p className="mb-3 font-semibold text-black-00">
            What NIS can help with
          </p>
          <ul className="flex flex-col gap-2.5">
            {HELPS.map(([icon, text]) => (
              <li className="flex items-start gap-3" key={icon}>
                <span className="mt-0.5 text-teal-80">
                  <Icon className="h-6 w-6" name={icon} />
                </span>
                <span className="text-body text-black-00">{text}</span>
              </li>
            ))}
          </ul>
        </div>

        <button
          className="inline-flex items-center gap-1.5 font-medium text-body-sm text-teal-80 underline underline-offset-2 hover:no-underline"
          onClick={onBenefits}
          type="button"
        >
          Learn more about each one
          <Icon className="h-5 w-5" name="arrowRight" strokeWidth={2} />
        </button>
      </div>

      <p className="mt-8 flex items-center gap-2 border-grey-20 border-t pt-6 text-body-sm text-grey-70">
        <Icon className="h-4 w-4 shrink-0" name="lock" />
        This is a guide only. Nothing you enter here is saved or shared.
      </p>
    </div>
  )
}

/* ── Screen: benefits quick reference ───────────────────────────────── */
const BENEFITS: Array<{
  icon: string
  tone: Tone
  title: string
  desc: string
}> = [
  {
    icon: 'sickness',
    tone: 'teal',
    title: 'Sickness Benefit',
    desc: 'If you cannot work because you are unwell, you still get money to live on.',
  },
  {
    icon: 'maternity',
    tone: 'pink',
    title: 'Maternity Benefit',
    desc: 'Income while you take time off to have your baby, so you can rest and recover.',
  },
  {
    icon: 'paternity',
    tone: 'blue',
    title: 'Paternity Benefit',
    desc: 'A short paid break for new fathers to be with their family.',
  },
  {
    icon: 'invalidity',
    tone: 'purple',
    title: 'Invalidity Pension',
    desc: 'If a long illness or accident stops you from working, you get ongoing support.',
  },
  {
    icon: 'survivors',
    tone: 'yellow',
    title: "Survivors' Benefit",
    desc: 'If something happens to you, your partner, children, or parents get help.',
  },
  {
    icon: 'pension',
    tone: 'green',
    title: 'Old-Age Contributory Pension',
    desc: 'A monthly income when you stop working, built up over the years from what you put in.',
  },
]

function BenefitsQuick({ onBack }: { onBack: () => void }) {
  return (
    <div>
      <h1 className="mb-2 font-bold text-[2.25rem] text-black-00 leading-[1.15] sm:text-[2.75rem]">
        Six ways NIS protects you.
      </h1>
      <p className="mb-6 text-[1.125rem] text-grey-70">
        Quick read: about a minute.
      </p>
      <div className="flex flex-col gap-3">
        {BENEFITS.map((b) => (
          <div
            className={`rounded-2xl border ${TONE[b.tone].border} ${TONE[b.tone].bg} p-4`}
            key={b.title}
          >
            <div className="flex items-start gap-3">
              <IconCircle name={b.icon} tone={b.tone} />
              <div className="min-w-0 flex-1">
                <p className="font-bold text-[1.2rem] text-black-00">
                  {b.title}
                </p>
                <p className="mt-1 text-[1.05rem] text-black-00">{b.desc}</p>
              </div>
            </div>
          </div>
        ))}
      </div>
      <div className="mt-6">
        <Button onClick={onBack} type="button" variant="secondary">
          Previous
        </Button>
      </div>
    </div>
  )
}

/* ── Screen: earnings ───────────────────────────────────────────────── */
function MoneyField({
  error,
  hint,
  id,
  label,
  max,
  onChange,
  prefix,
  value,
}: {
  error?: string
  hint: string
  id: string
  label: string
  max?: number
  onChange: (v: string) => void
  prefix?: string
  value: string
}) {
  const numeric = Number.parseFloat(value.replace(/,/g, '').trim())
  const overCeiling =
    max !== undefined && Number.isFinite(numeric) && numeric > max
  return (
    <div className={`${CARD} p-5`}>
      <label
        className="block font-semibold text-body text-black-00"
        htmlFor={id}
      >
        {label}
      </label>
      <p className="mt-1 mb-3 text-body-sm text-grey-70" id={`${id}-hint`}>
        {hint}
      </p>
      <div
        className={`inline-flex max-w-[16rem] items-center rounded-sm border-2 bg-white-00 transition-all focus-within:ring-4 focus-within:ring-teal-40 ${
          error ? 'border-red-80' : 'border-black-00'
        }`}
      >
        {prefix && (
          <span className="shrink-0 whitespace-nowrap pl-3 text-grey-70">
            {prefix}
          </span>
        )}
        <input
          aria-describedby={`${id}-hint${error ? ` ${id}-error` : ''}`}
          aria-invalid={error ? 'true' : undefined}
          className="w-full min-w-0 rounded-[inherit] bg-transparent p-3 text-[1.125rem] tabular-nums outline-none"
          id={id}
          inputMode="numeric"
          onInput={(e) => onChange(e.currentTarget.value)}
          type="text"
          value={value}
        />
      </div>
      {error && (
        <p className="mt-2 text-body-sm text-red-80" id={`${id}-error`}>
          {error}
        </p>
      )}
      {overCeiling && max !== undefined && (
        <div
          className="mt-4 border-blue-20 border-l-4 bg-grey-20/50 p-3 text-body-sm text-black-00"
          role="status"
        >
          The most NIS can insure is {money(max)} a month, so earning more than
          this will not increase most of your benefits.
        </div>
      )}
    </div>
  )
}

function IncomeStep({
  earningsVary,
  errorRef,
  errors,
  goodMonth,
  goodMonths,
  onBack,
  onContinue,
  onEarningsVaryChange,
  rates,
  setGoodMonth,
  setGoodMonths,
  setSlowMonth,
  setUsualMonth,
  slowMonth,
  usualMonth,
}: {
  earningsVary: 'yes' | 'no' | ''
  errorRef: RefObject<HTMLDivElement | null>
  errors: {
    earningsVary?: string
    usualMonth?: string
    goodMonth?: string
    slowMonth?: string
    goodMonths?: string
  }
  goodMonth: string
  goodMonths: string
  onBack: () => void
  onContinue: () => void
  onEarningsVaryChange: (value: 'yes' | 'no') => void
  rates: NisRates
  setGoodMonth: (v: string) => void
  setGoodMonths: (v: string) => void
  setSlowMonth: (v: string) => void
  setUsualMonth: (v: string) => void
  slowMonth: string
  usualMonth: string
}) {
  const varyOptions = [
    { id: 'yes' as const, label: 'Yes' },
    { id: 'no' as const, label: 'No' },
  ]
  const varyRadio = rovingRadioProps(
    varyOptions,
    (o) => `earnings-vary-${o.id}`,
    varyOptions.findIndex((o) => o.id === earningsVary),
    (i) => onEarningsVaryChange(varyOptions[i].id),
  )
  const errorItems = [
    errors.earningsVary && {
      label: errors.earningsVary,
      href: '#earnings-vary-yes',
    },
    errors.usualMonth && { label: errors.usualMonth, href: '#usual-month' },
    errors.goodMonth && { label: errors.goodMonth, href: '#good-month' },
    errors.slowMonth && { label: errors.slowMonth, href: '#slow-month' },
    errors.goodMonths && { label: errors.goodMonths, href: '#good-months' },
  ].filter(Boolean) as ErrorSummaryItem[]
  return (
    <div>
      {errorItems.length > 0 && (
        <div className="mb-6">
          <ErrorSummary
            errors={errorItems}
            ref={errorRef}
            title="There is a problem"
          />
        </div>
      )}
      <ServiceCaption />
      <h1 className="mb-2 font-bold text-[2.25rem] text-black-00 leading-[1.15] sm:text-[2.75rem]">
        Let&rsquo;s talk about your earnings.
      </h1>
      <p className="mb-6 text-[1.125rem] text-grey-70">
        Enter your best estimate. We use it to give you a real estimate that
        fits your life.
      </p>

      <div className={`${CARD} mb-4 p-5`}>
        <p
          className="font-semibold text-body text-black-00"
          id="earnings-vary-label"
        >
          Do your earnings change during the year?
        </p>
        <p
          className="mt-1 mb-3 text-body-sm text-grey-70"
          id="earnings-vary-hint"
        >
          For example, busier in season and quieter out of season.
        </p>
        {errors.earningsVary && (
          <p
            className="mb-2 font-semibold text-body-sm text-red-80"
            id="earnings-vary-error"
          >
            {errors.earningsVary}
          </p>
        )}
        <div
          aria-describedby={`earnings-vary-hint${errors.earningsVary ? ' earnings-vary-error' : ''}`}
          aria-labelledby="earnings-vary-label"
          className="flex gap-3"
          role="radiogroup"
        >
          {varyOptions.map((o, i) => {
            const selected = earningsVary === o.id
            return (
              <button
                aria-checked={selected}
                className={`min-w-[6rem] rounded-xl border-2 px-5 py-3 text-center font-semibold text-[1.125rem] transition-all focus-visible:ring-4 focus-visible:ring-teal-40 ${
                  selected
                    ? 'border-teal-80 bg-teal-10 text-black-00'
                    : 'border-grey-20 bg-white-00 text-black-00'
                }`}
                id={`earnings-vary-${o.id}`}
                key={o.id}
                onClick={() => onEarningsVaryChange(o.id)}
                onKeyDown={varyRadio[i].onKeyDown}
                role="radio"
                tabIndex={varyRadio[i].tabIndex}
                type="button"
              >
                {o.label}
              </button>
            )
          })}
        </div>
      </div>

      {earningsVary === 'no' && (
        <div className="flex flex-col gap-4">
          <MoneyField
            error={errors.usualMonth}
            hint="What you typically bring in each month. A rough number is fine."
            id="usual-month"
            label="How much do you usually earn each month?"
            max={rates.MAX_MONTHLY_INSURABLE}
            onChange={setUsualMonth}
            prefix="BDS $"
            value={usualMonth}
          />
        </div>
      )}

      {earningsVary === 'yes' && (
        <div className="flex flex-col gap-4">
          <MoneyField
            error={errors.goodMonth}
            hint="When work is steady and money comes in. A rough estimate is fine."
            id="good-month"
            label="What does a busy month look like?"
            onChange={setGoodMonth}
            prefix="BDS $"
            value={goodMonth}
          />
          <MoneyField
            error={errors.slowMonth}
            hint="When work is quiet: slow season, hurricane month, sickness. A rough number is fine."
            id="slow-month"
            label="And a slow month?"
            onChange={setSlowMonth}
            prefix="BDS $"
            value={slowMonth}
          />
          <MoneyField
            error={errors.goodMonths}
            hint="Enter a number from 1 to 12."
            id="good-months"
            label="How many busy months do you usually have in a year?"
            onChange={setGoodMonths}
            value={goodMonths}
          />
        </div>
      )}

      <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row">
        <Button onClick={onBack} type="button" variant="secondary">
          Previous
        </Button>
        <Button onClick={onContinue} type="button">
          Continue
        </Button>
      </div>
    </div>
  )
}

/* ── Screen: plan ───────────────────────────────────────────────────── */
// The options are deliberately unnamed (no Minimum/Moderate/Stronger tiers,
// no "Recommended" badge): each is just an amount to compare, so none reads
// as the endorsed choice. Only the minimum carries a label, because that
// amount is a rule, not a suggestion.
const TIERS: Array<{
  id: Tier
  label?: string
  tone: Tone
}> = [
  { id: Tier.Minimum, label: 'Minimum contribution', tone: 'yellow' },
  { id: Tier.Moderate, tone: 'green' },
  { id: Tier.Stronger, tone: 'teal' },
]

function PlanStep({
  earnings,
  error,
  errorRef,
  onBack,
  onContinue,
  rates,
  setTier,
  tier,
}: {
  earnings: EarningsInputs
  error: string
  errorRef: RefObject<HTMLDivElement | null>
  onBack: () => void
  onContinue: () => void
  rates: NisRates
  setTier: (t: Tier) => void
  tier: Tier | ''
}) {
  const suggested = suggestedContributions(earnings, rates)
  const monthlyAvg = monthlyAverage(earnings)
  // When the self-employed rate of the entered earnings comes out below the
  // minimum, the Minimum card explains why it shows the minimum rather than
  // the calculated amount.
  const rateFromEarnings = monthlyAvg * rates.SE_RATE
  const minimumApplies = rateFromEarnings < suggested[Tier.Minimum]
  const chosen = tier ? suggested[tier] : null
  const selTier = TIERS.find((t) => t.id === tier)
  const tierRadio = rovingRadioProps(
    TIERS,
    (t) => `tier-${t.id}`,
    TIERS.findIndex((t) => t.id === tier),
    (i) => setTier(TIERS[i].id),
  )

  return (
    <div>
      {error && (
        <div className="mb-6">
          <ErrorSummary
            errors={[{ label: error, href: '#tier-minimum' }]}
            ref={errorRef}
            title="There is a problem"
          />
        </div>
      )}
      <ServiceCaption />
      <h1 className="mb-2 font-bold text-[2.25rem] text-black-00 leading-[1.15] sm:text-[2.75rem]">
        Choose an amount to compare
      </h1>
      <p className="mb-5 text-[1.125rem] text-grey-70">
        Compare how much you could pay and the benefits you may get. You can
        choose a different amount when you make a payment.
      </p>

      {/* A caption, not a card: the contribution levels below are the things to
          choose, so this recap of what was entered stays plain text. */}
      <div className="mb-5 flex flex-wrap items-baseline gap-x-2 gap-y-1 border-grey-20 border-b pb-3 text-[1.125rem]">
        <span className="text-grey-70">Average monthly earnings</span>
        <span className="font-semibold text-black-00 tabular-nums">
          {money(monthlyAvg)}
        </span>
        <button className="govbb-link ml-auto" onClick={onBack} type="button">
          Change your earnings
        </button>
      </div>

      <div className={error ? 'border-red-80 border-l-4 pl-4' : ''}>
        {error && (
          <p
            className="mb-2 font-semibold text-body-sm text-red-80"
            id="tier-error"
          >
            {error}
          </p>
        )}
        <div
          aria-describedby={error ? 'tier-error' : undefined}
          aria-label="Contribution amount to compare"
          className="flex flex-col gap-3"
          role="radiogroup"
        >
          {TIERS.map((t, i) => {
            const selected = tier === t.id
            const tone = TONE[t.tone]
            return (
              <button
                aria-checked={selected}
                className={`rounded-xl border-2 ${tone.bg} ${
                  selected
                    ? `${tone.borderStrong} shadow-[inset_0_0_0_2px] `
                    : tone.border
                } p-4 text-left transition-shadow focus:outline-none focus-visible:ring-4 focus-visible:ring-teal-40 ${
                  selected ? tone.text : ''
                }`}
                id={`tier-${t.id}`}
                key={t.id}
                onClick={() => setTier(t.id)}
                onKeyDown={tierRadio[i].onKeyDown}
                role="radio"
                tabIndex={tierRadio[i].tabIndex}
                type="button"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 text-black-00">
                    {t.label && (
                      <p className="mb-1 font-semibold text-body-sm text-grey-70">
                        {t.label}
                      </p>
                    )}
                    <p className="font-bold text-[2rem] tabular-nums leading-none">
                      {money(suggested[t.id])}
                      <span className="font-normal text-body-sm text-grey-70">
                        {' '}
                        /month
                      </span>
                    </p>
                    <p className="mt-1 text-body-sm text-grey-70">
                      About{' '}
                      <span className="tabular-nums">
                        {money((suggested[t.id] * 12) / 52)}
                      </span>{' '}
                      a week
                    </p>
                    {t.id === Tier.Minimum && minimumApplies && (
                      <p className="mt-3 text-body-sm text-black-00">
                        <strong>Why have we shown this minimum</strong>
                        <br />
                        {(rates.SE_RATE * 100).toFixed(2)}% of the{' '}
                        <span className="tabular-nums">
                          {money(monthlyAvg)}
                        </span>{' '}
                        monthly earnings you entered is about{' '}
                        <span className="tabular-nums">
                          {money(rateFromEarnings)}
                        </span>
                        . The lowest contribution is{' '}
                        <span className="tabular-nums">
                          {money(suggested[Tier.Minimum])}
                        </span>{' '}
                        a month, so we have shown the minimum.
                      </p>
                    )}
                  </div>
                  <span
                    className={`mt-1 inline-flex h-6 w-6 shrink-0 rounded-full ${
                      selected
                        ? `${tone.fill} shadow-[0_0_0_3px_#fff]`
                        : 'border-2 border-grey-70'
                    }`}
                  />
                </div>
              </button>
            )
          })}
        </div>
      </div>

      {chosen !== null && selTier && (
        <div
          className="mt-6 rounded-3xl p-6 text-white-00"
          style={{
            backgroundImage:
              'linear-gradient(to bottom right, var(--color-teal-80), var(--color-blue-40))',
          }}
        >
          <div className="mb-1 flex items-start justify-between gap-3">
            <p className="font-semibold text-[0.95rem] text-teal-20 uppercase tracking-wide">
              Your selected amount
            </p>
            {selTier.label && (
              <span
                className={`inline-flex items-center rounded-full ${TONE[selTier.tone].bg} ${TONE[selTier.tone].text} px-4 py-1.5 font-bold text-[1.05rem]`}
              >
                {selTier.label}
              </span>
            )}
          </div>
          <p className="mb-1 font-bold text-[2rem] tabular-nums leading-tight">
            {money(chosen)}
            <span className="font-normal text-body-sm text-teal-20">
              {' '}
              / month
            </span>
          </p>
          <p className="text-body-sm text-white-00/90">
            About{' '}
            <strong className="tabular-nums">
              {money((chosen * 12) / 52)}
            </strong>{' '}
            a week.
          </p>
          <div className="mt-4 border-white-00/20 border-t pt-4">
            <p className="text-[0.95rem] text-teal-20 uppercase tracking-wide">
              In a year
            </p>
            <p className="font-bold text-[1.3rem] tabular-nums">
              {money(chosen * 12)}
            </p>
          </div>
        </div>
      )}

      <div className="mt-6 space-y-2 border-blue-20 border-l-4 bg-grey-20/50 p-4 text-body-sm text-black-00">
        <p>
          <strong>Busy month?</strong> Pay a bit more.{' '}
          <strong>Slow month?</strong> Pay less, or skip it. What matters is
          your total for the year.
        </p>
        <p>
          <strong>Benefits start</strong> after one full year of contributions
          (at least {money(rates.MIN_ANNUAL_CONTRIBUTION)}).
        </p>
      </div>

      <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row">
        <Button onClick={onBack} type="button" variant="secondary">
          Previous
        </Button>
        <Button onClick={onContinue} type="button">
          See your estimated benefits
        </Button>
      </div>
    </div>
  )
}

/* ── Screen: result ─────────────────────────────────────────────────── */
function BenefitCard({
  defaultOpen,
  icon,
  title,
  tone,
  explain,
  without,
  withNis,
}: {
  defaultOpen?: boolean
  icon: string
  title: string
  tone: Tone
  explain: ReactNode
  without: ReactNode
  withNis: ReactNode
}) {
  return (
    <details
      className="group overflow-hidden rounded-xl border border-grey-20 bg-white-00"
      open={defaultOpen}
    >
      <summary className="flex cursor-pointer list-none items-center gap-3 p-4 [&::-webkit-details-marker]:hidden">
        <IconCircle name={icon} tint tone={tone} />
        <span className="min-w-0 flex-1 font-semibold text-body text-black-00">
          {title}
        </span>
        <Icon
          className="h-6 w-6 shrink-0 text-black-00 transition-transform group-open:rotate-180"
          name="chevronDown"
          strokeWidth={2.25}
        />
      </summary>
      <div className="flex flex-col gap-3 border-grey-20 border-t px-4 pt-4 pb-5">
        <p className="text-[1.125rem] text-black-00">{explain}</p>
        <div className="rounded-lg border border-grey-20 bg-grey-20/40 p-3">
          <p className="mb-1 font-semibold text-[0.95rem] text-grey-70 uppercase tracking-wide">
            Without NIS
          </p>
          <p className="text-[1.125rem] text-black-00">{without}</p>
        </div>
        <div className="rounded-lg border border-green-20 bg-green-10 p-3">
          <p className="mb-1 font-semibold text-[0.95rem] text-green-80 uppercase tracking-wide">
            With NIS
          </p>
          <p className="text-[1.125rem] text-black-00">{withNis}</p>
        </div>
      </div>
    </details>
  )
}

function ResultStep({
  earnings,
  onBack,
  onNext,
  rates,
  tier,
}: {
  earnings: EarningsInputs
  onBack: () => void
  onNext: () => void
  rates: NisRates
  tier: Tier
}) {
  const b = estimateBenefits(earnings, tier, rates)

  const items: Array<{
    icon: string
    title: string
    tone: Tone
    explain: ReactNode
    without: ReactNode
    estimate: ReactNode
  }> = [
    {
      icon: 'sickness',
      title: 'Sickness Benefit',
      tone: 'teal',
      explain: 'May help if you cannot work because you are ill.',
      without: 'Time off to recover would be unpaid.',
      estimate: (
        <>
          Based on the contribution you selected, your estimated Sickness
          Benefit is about <PerWeek weekly={b.sicknessWeekly} />. If you
          qualify, NIS may pay it for up to {rates.SICKNESS_MAX_WEEKS} weeks
          and, in some cases, for up to {rates.SICKNESS_MAX_WEEKS} more weeks.
        </>
      ),
    },
    {
      icon: 'maternity',
      title: 'Maternity Benefit',
      tone: 'pink',
      explain: 'May help mothers who take time off to have a baby.',
      without: 'Time off to have your baby would be unpaid.',
      estimate: (
        <>
          If you qualify, you may get about{' '}
          <PerWeek weekly={b.maternityWeekly} /> in Maternity Benefit, based on
          your earnings, for your time off.
        </>
      ),
    },
    {
      icon: 'paternity',
      title: 'Paternity Benefit',
      tone: 'blue',
      explain: 'May help fathers who take time off after a baby is born.',
      without: 'Time off after your baby arrives would be unpaid.',
      estimate: (
        <>
          If you qualify, you may get a {rates.PATERNITY_WEEKS}-week paid
          Paternity Benefit break of about{' '}
          <PerWeek weekly={b.paternityWeekly} />.
        </>
      ),
    },
    {
      icon: 'invalidity',
      title: 'Invalidity Pension',
      tone: 'purple',
      explain:
        'May help if a long-term illness or injury stops you from working.',
      without:
        'There would be no ongoing income if you could not work long-term.',
      estimate: (
        <>
          If you qualify, you may get ongoing Invalidity Pension income of about{' '}
          <PerWeek weekly={b.invalidityWeekly} /> (at least{' '}
          {money(rates.INVALIDITY_MIN_WEEKLY)} a week).
        </>
      ),
    },
    {
      icon: 'survivors',
      title: "Survivors' Benefit",
      tone: 'yellow',
      explain: 'May help some family members after you die.',
      without: 'Your family would not receive this support.',
      estimate: (
        <>
          If they qualify, Survivors&rsquo; Benefit may share about{' '}
          <PerWeek weekly={b.survivorsWeekly} /> among your partner, children or
          parents, plus a {money(b.childGrant)} grant per child.
        </>
      ),
    },
    {
      icon: 'pension',
      title: 'Old-Age Contributory Pension',
      tone: 'green',
      explain: (
        <>May provide regular support from age {rates.PENSIONABLE_AGE}.</>
      ),
      without: 'You would need to fund your retirement another way.',
      estimate: (
        <>
          If you qualify, you may get an Old-Age Pension for life from age{' '}
          {rates.PENSIONABLE_AGE}, starting around{' '}
          <PerWeek weekly={b.pensionWeekly} /> and growing the longer you
          contribute.
        </>
      ),
    },
    {
      icon: 'shield',
      title: 'Funeral Grant',
      tone: 'teal',
      explain: 'May help with funeral costs.',
      without: 'Funeral costs would fall to your family.',
      estimate: (
        <>
          If you qualify, a one-time Funeral Grant of{' '}
          <strong className="tabular-nums">{money(b.funeralGrant)}</strong> may
          help your family with the costs. Included at every level.
        </>
      ),
    },
  ]

  return (
    <div>
      <ServiceCaption />
      <h1 className="mb-2 font-bold text-[2.25rem] text-black-00 leading-[1.15] sm:text-[2.75rem]">
        Benefits you may get
      </h1>
      <p className="mb-6 text-[1.125rem] text-grey-70">
        These estimates are based on the{' '}
        <strong className="text-black-00 tabular-nums">
          {money(b.monthlyContribution)}
        </strong>{' '}
        a month contribution you selected. They are not based directly on the
        earnings you entered. NIS will confirm whether you qualify and how much
        you may get when you claim.
      </p>
      <p className="mb-3 text-body-sm text-grey-70">
        Select a benefit to see who may get it and when.
      </p>

      <div className="flex flex-col gap-3">
        {items.map((it, i) => (
          <BenefitCard
            defaultOpen={i === 0}
            explain={it.explain}
            icon={it.icon}
            key={it.title}
            title={it.title}
            tone={it.tone}
            without={it.without}
            withNis={it.estimate}
          />
        ))}
      </div>

      <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row">
        <Button onClick={onBack} type="button" variant="secondary">
          Previous
        </Button>
        <Button onClick={onNext} type="button">
          Show me next steps
        </Button>
      </div>
    </div>
  )
}

/* ── Screen: next steps ─────────────────────────────────────────────── */
function NextSteps({
  onBack,
  onRestart,
}: {
  onBack: () => void
  onRestart: () => void
}) {
  const serviceHref =
    '/money-financial-support/national-insurance-for-self-employed-workers'
  return (
    <div>
      <ServiceCaption />
      <h1 className="mb-2 font-bold text-[2.25rem] text-black-00 leading-[1.15] sm:text-[2.75rem]">
        What to do next
      </h1>
      <p className="mb-6 text-[1.125rem] text-grey-70">
        Below are a few steps you could take:
      </p>

      <ul className="flex flex-col gap-3 text-[1.125rem]">
        <li>
          <Link href={`${serviceHref}/how-to-get-your-benefits`}>
            Find out how to get your benefits
          </Link>
        </li>
        <li>
          <Link href={`${serviceHref}#make-a-payment`}>
            See how and when to pay National Insurance
          </Link>
        </li>
      </ul>

      <h2 className="mt-8 mb-2 font-bold text-body-lg text-black-00">
        Get help
      </h2>
      <p className="text-[1.125rem]">
        Contact the <strong>Self-Employed Unit</strong> at NIS by calling{' '}
        <strong>431-7400</strong>, or visit the <strong>NIS office</strong> in
        person.
      </p>
      <p className="mt-4 text-[1.125rem]">
        <strong>NIS office</strong>
        <br />
        National Insurance and Social Security Service
        <br />
        Frank Walcott Building
        <br />
        Culloden Road
        <br />
        St. Michael
      </p>

      <div className="mt-8 flex flex-col-reverse gap-3 sm:flex-row">
        <Button onClick={onBack} type="button" variant="secondary">
          Previous
        </Button>
        <Button onClick={onRestart} type="button">
          Return to start
        </Button>
      </div>
    </div>
  )
}
