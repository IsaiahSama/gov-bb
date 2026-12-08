import {
  Button,
  ButtonGroup,
  DateInput,
  ErrorSummary,
  Heading,
  Input,
  Radio,
  RadioGroup,
  ServiceHeading,
  ShowHide,
  Text,
} from '@govtech-bb/react'
import type { DateInputValue } from '@govtech-bb/react'
import { useNavigate } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { trackEvent } from '@/lib/analytics'
import { money } from '@/lib/money'
import {
  avgWeeklyFromSimple,
  ceilingFor,
  completeYears,
  Employment,
  PayPeriod,
  Reason,
  ReasonLabel,
  tieredWeeks,
} from '../-lib/compute'
import type { SeveranceRates } from '../-lib/compute'

type Step = 'q-employment' | 'q-reason' | 'q-years' | 'q-pay' | 'result'

const START_PATH_SPLAT = 'money-financial-support/calculate-severance-pay/start'
const SERVICE_TITLE = 'Find out how much severance payment you are owed'

const EMPLOYMENT_LABELS: Record<Employment, string> = {
  yes: 'Yes',
  no: 'No',
}

type IneligibleKey = 'self-employed' | 'reason-not-covered' | 'under-two-years'

interface IneligibleVariant {
  title: string
  body: ReactNode
}

const INELIGIBLE_VARIANTS: Record<IneligibleKey, IneligibleVariant> = {
  'self-employed': {
    title: 'You do not qualify for severance payment',
    body: 'Severance payment is only available to employees who were sent home from a job. If your situation is different, contact the NIS Severance Payment Department to check what support you may be owed.',
  },
  'reason-not-covered': {
    title: 'We cannot give you an estimate',
    body: 'This tool covers redundancy, natural disasters, lay-off or short time, and death of employer. If your situation is different, contact the NIS Severance Payment Department to check what you may be owed.',
  },
  'under-two-years': {
    title: 'You may not qualify yet',
    body: (
      <>
        To qualify for severance payment, you generally need to have worked for
        the same employer for at least{' '}
        <strong>2 complete years (104 weeks)</strong> without a significant
        break in service. If you are close to 2 years, contact the NIS Severance
        Payment Department.
      </>
    ),
  },
}

const PERIOD_LABELS: Record<
  PayPeriod,
  { adverb: string; choice: string; avg: string; payLabel: string }
> = {
  weekly: {
    adverb: 'weekly',
    choice: 'Weekly',
    avg: 'Average weekly pay',
    payLabel: 'Average weekly pay in the last two years (BDS$)',
  },
  monthly: {
    adverb: 'monthly',
    choice: 'Monthly',
    avg: 'Average monthly pay',
    payLabel: 'Average monthly pay in the last two years (BDS$)',
  },
}

const emptyDate: DateInputValue = { day: '', month: '', year: '' }

type ParseDateResult =
  | { ok: true; date: Date; iso: string }
  | { ok: false; reason: 'incomplete' | 'invalid' }

function parseDate(parts: DateInputValue): ParseDateResult {
  if (!(parts.day && parts.month && parts.year))
    return { ok: false, reason: 'incomplete' }
  const d = Number.parseInt(parts.day, 10)
  const m = Number.parseInt(parts.month, 10)
  const y = Number.parseInt(parts.year, 10)
  if (
    !(Number.isFinite(d) && Number.isFinite(m) && Number.isFinite(y)) ||
    d < 1 ||
    d > 31 ||
    m < 1 ||
    m > 12 ||
    y < 1900 ||
    y > 2100
  )
    return { ok: false, reason: 'invalid' }
  const dt = new Date(y, m - 1, d)
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d)
    return { ok: false, reason: 'invalid' }
  const iso = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
  return { ok: true, date: dt, iso }
}

function ServiceTitle() {
  return (
    <div className="border-blue-20 border-l-4 py-xs pl-s">
      <Text as="p" className="text-grey-70">
        {SERVICE_TITLE}
      </Text>
    </div>
  )
}

function IneligibleResult({ variant }: { variant: IneligibleVariant }) {
  return (
    <div className="mb-6">
      <div className="rounded-sm bg-blue-10 px-6 py-4">
        <Heading as="h2" className="text-black-00">
          {variant.title}
        </Heading>
      </div>
      <Text as="p" className="mt-3 text-grey-70" size="body-sm">
        Based on the information you gave us
      </Text>
      <Text as="p" className="mt-2" size="body">
        {variant.body}
      </Text>
    </div>
  )
}

export function SeveranceCalculator({ rates }: { rates: SeveranceRates }) {
  const navigate = useNavigate()
  const [step, setStep] = useState<Step>('q-employment')
  const [employment, setEmployment] = useState<Employment | ''>('')
  const [reason, setReason] = useState<Reason | ''>('')
  const [start, setStart] = useState<DateInputValue>(emptyDate)
  const [end, setEnd] = useState<DateInputValue>(emptyDate)
  const [period, setPeriod] = useState<PayPeriod>(PayPeriod.Weekly)
  const [simpleAvg, setSimpleAvg] = useState('')

  const parsedAvg = Number.parseFloat(simpleAvg.replace(/,/g, '').trim())
  const simpleAvgNum = Number.isFinite(parsedAvg) ? parsedAvg : 0
  const periodLabels = PERIOD_LABELS[period]

  const [employmentError, setEmploymentError] = useState('')
  const [reasonError, setReasonError] = useState('')
  const [startError, setStartError] = useState('')
  const [endError, setEndError] = useState('')
  const [payError, setPayError] = useState('')

  // One step view per question shown: the ref survives StrictMode's second
  // effect run. The result step sends tool-result instead.
  const viewedStep = useRef<Step | null>(null)
  useEffect(() => {
    if (viewedStep.current === step) return
    viewedStep.current = step
    if (step !== 'result') {
      trackEvent('tool-step-view', { tool: 'severance-calculator', step })
    }
  }, [step])

  const go = (next: Step) => {
    setStep(next)
    if (typeof window !== 'undefined') window.scrollTo({ top: 0 })
  }

  const startResult = parseDate(start)
  const endResult = parseDate(end)
  const startIso = startResult.ok ? startResult.iso : ''
  const endIso = endResult.ok ? endResult.iso : ''
  const endYear = endResult.ok ? endResult.date.getFullYear() : null
  const years = startIso && endIso ? completeYears(startIso, endIso) : 0
  const { weekly: avgWeekly } = avgWeeklyFromSimple(
    simpleAvgNum,
    period,
    endYear,
    rates,
  )
  const entitledWeeks = tieredWeeks(years, rates)
  const severance = entitledWeeks * avgWeekly

  let ineligibleKey: IneligibleKey | null = null
  if (employment === Employment.Yes) ineligibleKey = 'self-employed'
  else if (reason === Reason.Other) ineligibleKey = 'reason-not-covered'
  else if (reason && years < 2) ineligibleKey = 'under-two-years'

  const isEligible =
    employment !== Employment.Yes &&
    reason !== '' &&
    reason !== Reason.Other &&
    years >= 2

  // Sent by the answer that settles the result, with the outcome code only:
  // never the dates, pay or amount (ADR 0138).
  function showResult() {
    if (ineligibleKey) {
      trackEvent('tool-result', {
        tool: 'severance-calculator',
        outcome: 'not-eligible',
        reason: ineligibleKey,
      })
    } else {
      trackEvent('tool-result', {
        tool: 'severance-calculator',
        outcome: 'eligible',
      })
    }
    go('result')
  }

  function submitEmployment() {
    setEmploymentError('')
    if (!employment) {
      setEmploymentError('Select yes or no')
      trackEvent('tool-error', {
        tool: 'severance-calculator',
        step: 'q-employment',
        error: 'required',
      })
      return
    }
    if (employment === Employment.Yes) {
      showResult()
      return
    }
    go('q-reason')
  }

  function submitReason() {
    setReasonError('')
    if (!reason) {
      setReasonError('Select why you were sent home')
      trackEvent('tool-error', {
        tool: 'severance-calculator',
        step: 'q-reason',
        error: 'required',
      })
      return
    }
    if (reason === Reason.Other) {
      showResult()
      return
    }
    go('q-years')
  }

  function submitYears() {
    setStartError('')
    setEndError('')
    const today = new Date()
    today.setHours(23, 59, 59, 999)
    let sErr = ''
    let eErr = ''
    if (!startResult.ok) {
      sErr =
        startResult.reason === 'incomplete'
          ? 'Enter your start date including day, month and year'
          : 'Enter a real start date'
    } else if (startResult.date > today) {
      sErr = 'Start date cannot be in the future'
    }
    if (!endResult.ok) {
      eErr =
        endResult.reason === 'incomplete'
          ? 'Enter your last day at work including day, month and year'
          : 'Enter a real end date'
    } else if (startResult.ok && endResult.date <= startResult.date) {
      eErr = 'End date must be after start date'
    }
    setStartError(sErr)
    setEndError(eErr)
    if (sErr || eErr) {
      const missing = [startResult, endResult].some(
        (r) => !r.ok && r.reason === 'incomplete',
      )
      trackEvent('tool-error', {
        tool: 'severance-calculator',
        step: 'q-years',
        error: missing ? 'required' : 'format',
      })
      return
    }
    if (years < 2) {
      showResult()
      return
    }
    go('q-pay')
  }

  function submitPay() {
    setPayError('')
    if (simpleAvgNum <= 0) {
      setPayError(`Enter your average ${periodLabels.adverb} pay`)
      trackEvent('tool-error', {
        tool: 'severance-calculator',
        step: 'q-pay',
        error: simpleAvg.trim() ? 'format' : 'required',
      })
      return
    }
    showResult()
  }

  function restart() {
    trackEvent('tool-action', {
      tool: 'severance-calculator',
      action: 'restart',
    })
    setStep('q-employment')
    setEmployment('')
    setReason('')
    setStart(emptyDate)
    setEnd(emptyDate)
    setPeriod(PayPeriod.Weekly)
    setSimpleAvg('')
    setEmploymentError('')
    setReasonError('')
    setStartError('')
    setEndError('')
    setPayError('')
    if (typeof window !== 'undefined') window.scrollTo({ top: 0 })
  }

  return (
    <div className="govbb-width-container govbb-main-wrapper">
      {step === 'q-employment' && (
        <form
          className="flex flex-col gap-6"
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            submitEmployment()
          }}
        >
          {employmentError && (
            <ErrorSummary
              errors={[{ href: '#employment-yes', label: employmentError }]}
              title="There is a problem"
            />
          )}
          <ServiceHeading service={SERVICE_TITLE}>
            Are you self-employed?
          </ServiceHeading>
          <RadioGroup
            error={employmentError || undefined}
            legend="Choose one"
            name="employment"
            onValueChange={(v) => setEmployment(v as Employment)}
            value={employment || undefined}
          >
            {(
              Object.entries(EMPLOYMENT_LABELS) as Array<[Employment, string]>
            ).map(([value, label]) => (
              <Radio
                id={`employment-${value}`}
                key={value}
                label={label}
                value={value}
              />
            ))}
          </RadioGroup>
          <ButtonGroup>
            <Button
              onClick={() =>
                navigate({
                  to: '/$',
                  params: { _splat: START_PATH_SPLAT },
                })
              }
              type="button"
              variant="secondary"
            >
              Previous
            </Button>
            <Button type="submit">Continue</Button>
          </ButtonGroup>
        </form>
      )}

      {step === 'q-reason' && (
        <form
          className="flex flex-col gap-6"
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            submitReason()
          }}
        >
          {reasonError && (
            <ErrorSummary
              errors={[{ href: '#reason-redundancy', label: reasonError }]}
              title="There is a problem"
            />
          )}
          <ServiceHeading service={SERVICE_TITLE}>
            Why were you sent home?
          </ServiceHeading>
          <RadioGroup
            error={reasonError || undefined}
            legend="Choose one"
            name="reason"
            onValueChange={(v) => setReason(v as Reason)}
            value={reason || undefined}
          >
            {(Object.entries(ReasonLabel) as Array<[Reason, string]>).map(
              ([value, label]) => (
                <Radio
                  id={`reason-${value}`}
                  key={value}
                  label={label}
                  value={value}
                />
              ),
            )}
          </RadioGroup>
          <ButtonGroup>
            <Button
              onClick={() => go('q-employment')}
              type="button"
              variant="secondary"
            >
              Previous
            </Button>
            <Button type="submit">Continue</Button>
          </ButtonGroup>
        </form>
      )}

      {step === 'q-years' && (
        <form
          className="flex flex-col gap-6"
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            submitYears()
          }}
        >
          {(startError || endError) && (
            <ErrorSummary
              errors={[
                ...(startError
                  ? [{ href: '#start-date-day', label: startError }]
                  : []),
                ...(endError
                  ? [{ href: '#end-date-day', label: endError }]
                  : []),
              ]}
              title="There is a problem"
            />
          )}
          <ServiceHeading service={SERVICE_TITLE}>
            When did you work for this employer?
          </ServiceHeading>
          <ul className="list-disc space-y-2 pl-7">
            <li>Enter the date you started and your last day at work.</li>
            <li>
              You need at least <strong>2 years</strong> of continuous service
              to qualify for severance payment.
            </li>
            <li>
              The law counts a maximum of{' '}
              <strong>{rates.maxYearsCounted} years</strong>.
            </li>
          </ul>

          <DateInput
            description="The first day you worked for this employer. For example, 27 3 1990"
            error={startError || undefined}
            legend="Start date"
            name="start-date"
            onChange={setStart}
            dayProps={{ required: true }}
            monthProps={{ required: true }}
            yearProps={{ required: true }}
            value={start}
          />

          <DateInput
            description="Your last day at work. For example, 27 3 1990"
            error={endError || undefined}
            legend="End date"
            name="end-date"
            onChange={setEnd}
            dayProps={{ required: true }}
            monthProps={{ required: true }}
            yearProps={{ required: true }}
            value={end}
          />

          <ButtonGroup>
            <Button
              onClick={() => go('q-reason')}
              type="button"
              variant="secondary"
            >
              Previous
            </Button>
            <Button type="submit">Continue</Button>
          </ButtonGroup>
        </form>
      )}

      {step === 'q-pay' && (
        <form
          className="flex flex-col gap-6"
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            submitPay()
          }}
        >
          {payError && (
            <ErrorSummary
              errors={[{ href: '#simple-avg', label: payError }]}
              title="There is a problem"
            />
          )}
          <ServiceHeading service={SERVICE_TITLE}>
            Your insurable earnings
          </ServiceHeading>
          <Text as="p" size="body">
            Enter your usual gross pay. We'll use it as the average over the
            last 104 weeks (2 years).
          </Text>

          <RadioGroup
            description="Choose one"
            legend="How are you paid?"
            name="pay-period"
            onValueChange={(v) => setPeriod(v as PayPeriod)}
            value={period}
          >
            <Radio id="period-weekly" label="Weekly" value="weekly" />
            <Radio id="period-monthly" label="Monthly" value="monthly" />
          </RadioGroup>

          <div className="max-w-[16rem]">
            <Input
              description="Your usual gross pay. Include overtime or bonuses."
              error={payError || undefined}
              id="simple-avg"
              inputMode="decimal"
              label={periodLabels.payLabel}
              onInput={(e) => setSimpleAvg(e.currentTarget.value)}
              required
              value={simpleAvg}
            />
          </div>

          <ButtonGroup>
            <Button
              onClick={() => go('q-years')}
              type="button"
              variant="secondary"
            >
              Previous
            </Button>
            <Button type="submit">Continue</Button>
          </ButtonGroup>
        </form>
      )}

      {step === 'result' && (
        <div className="flex flex-col gap-6">
          <ServiceTitle />
          {ineligibleKey && (
            <IneligibleResult variant={INELIGIBLE_VARIANTS[ineligibleKey]} />
          )}

          {isEligible && (
            <EligibleResult
              avgWeekly={avgWeekly}
              endYear={endYear}
              entitledWeeks={entitledWeeks}
              period={period}
              rates={rates}
              severance={severance}
              simpleAvgNum={simpleAvgNum}
              years={years}
            />
          )}

          <Heading as="h2">Need help or advice?</Heading>
          <Text as="p" size="body">
            Contact the <strong>NIS Severance Payment Department</strong>. They
            can give you free advice and help you claim if your employer does
            not pay.
          </Text>
          <Text as="p" size="body">
            NIS Severance Payment Department
            <br />
            Frank Walcott Building
            <br />
            Culloden Road
            <br />
            St. Michael
          </Text>
          <Text as="p" size="body">
            Phone:{' '}
            <a
              href="tel:+12464317400"
              onClick={() =>
                trackEvent('tool-action', {
                  tool: 'severance-calculator',
                  action: 'call',
                })
              }
            >
              +1 246-431-7400
            </a>
            , extensions 1502 to 1509
          </Text>
          <div>
            <Button onClick={restart} type="button" variant="secondary">
              Start again
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}

function EligibleResult({
  avgWeekly,
  endYear,
  entitledWeeks,
  period,
  rates,
  severance,
  simpleAvgNum,
  years,
}: {
  avgWeekly: number
  endYear: number | null
  entitledWeeks: number
  period: PayPeriod
  rates: SeveranceRates
  severance: number
  simpleAvgNum: number
  years: number
}) {
  const { maxYearsCounted, tierBoundaries, weeksPerYear } = rates
  const countedYears = Math.min(years, maxYearsCounted)
  const tier1Years = Math.min(countedYears, tierBoundaries.tier1)
  const tier2Years = Math.max(
    Math.min(
      countedYears - tierBoundaries.tier1,
      tierBoundaries.tier2 - tierBoundaries.tier1,
    ),
    0,
  )
  const tier3Years = Math.max(
    Math.min(
      countedYears - tierBoundaries.tier2,
      maxYearsCounted - tierBoundaries.tier2,
    ),
    0,
  )
  const tier1Pay = tier1Years * weeksPerYear.tier1 * avgWeekly
  const tier2Pay = tier2Years * weeksPerYear.tier2 * avgWeekly
  const tier3Pay = tier3Years * weeksPerYear.tier3 * avgWeekly
  const ceiling = endYear ? ceilingFor(endYear, rates) : null
  const rawWeekly =
    period === PayPeriod.Monthly ? (simpleAvgNum * 12) / 52 : simpleAvgNum
  const ceilingApplied = Boolean(ceiling) && rawWeekly > (ceiling?.weekly ?? 0)

  return (
    <>
      <div className="rounded-sm bg-green-80 p-m text-white-00">
        <Heading as="h2" className="text-white-00">
          Your severance payment estimate
        </Heading>
        <p className="wrap-break-word mt-1 font-bold text-3xl">
          {money(severance)}
        </p>
      </div>

      <div className="border-red-80 border-l-4 bg-red-10 p-4">
        <Text as="p" size="body">
          <strong>This is the estimated amount you may be entitled to.</strong>{' '}
          It is calculated under the Severance Payments Act (Cap. 355A). Your
          contract of employment may entitle you to more.
        </Text>
        <Text as="p" className="mt-2" size="body">
          This is not legal advice. Contact the{' '}
          <strong>NIS Severance Payment Department</strong> if you are unsure
          about your entitlement.
        </Text>
      </div>

      <Text as="p" size="body">
        The same calculation applies whether you were made redundant, your
        workplace was damaged by a disaster, you were laid off or put on short
        time for a long period, your employer died, or the business closed or
        was reconstructed.
      </Text>

      <ShowHide summary="How your severance is worked out">
        <div className="space-y-4">
          <Text as="p" size="body">
            The Severance Payments Act gives you a number of weeks of pay for
            every complete year you worked with the same employer:
          </Text>
          <ul className="list-disc space-y-2 pl-7">
            <li>
              <strong>{weeksPerYear.tier1} weeks</strong> of gross pay for each
              year up to {tierBoundaries.tier1} years
            </li>
            <li>
              <strong>{weeksPerYear.tier2} weeks</strong> of gross pay for each
              year between {tierBoundaries.tier1 + 1} and {tierBoundaries.tier2}{' '}
              years
            </li>
            <li>
              <strong>{weeksPerYear.tier3} weeks</strong> of gross pay for each
              year between {tierBoundaries.tier2 + 1} and {maxYearsCounted}{' '}
              years
            </li>
          </ul>
          <Text as="p" size="body">
            Only the most recent <strong>{maxYearsCounted} years</strong> of
            your employment count. Anything earlier is not included.
          </Text>

          <Heading as="h3">Your average weekly pay</Heading>
          <Text as="p" size="body">
            NIS works out your average weekly pay using your{' '}
            <strong>insurable earnings</strong> over the last 104 weeks (the
            last 2 years), divided by 104.
          </Text>
          <Text as="p" size="body">
            Insurable earnings are the wages NIS records contributions on. They
            include your regular pay plus overtime, commissions, service
            charges, production bonuses, and holiday pay.
          </Text>
          {period === PayPeriod.Monthly && (
            <Text as="p" size="body">
              You told us you earn, on average,{' '}
              <strong>{money(simpleAvgNum)}</strong> a month. We turned that
              into a weekly amount by multiplying by 12 (months in a year) and
              dividing by 52 (weeks in a year):{' '}
              <strong>{money(rawWeekly)}</strong> a week.
            </Text>
          )}
          {ceilingApplied && ceiling && (
            <Text as="p" size="body">
              By law, NIS caps the weekly pay used in this calculation at the{' '}
              <strong>maximum insurable earnings ceiling</strong>. In {endYear}{' '}
              that ceiling is <strong>{money(ceiling.weekly)} a week</strong>,
              so we used that instead of your full average.
            </Text>
          )}
          <Text as="p" size="body">
            We used <strong>{money(avgWeekly)} a week</strong> for your
            calculation.
          </Text>

          <GapWeeksExample
            entitledWeeks={entitledWeeks}
            rawWeekly={rawWeekly}
            severance={severance}
          />

          <Heading as="h3">Your calculation</Heading>
          <Text as="p" size="body">
            You worked for <strong>{countedYears} complete years</strong>
            {years > maxYearsCounted && (
              <>
                {' '}
                (we counted the most recent {maxYearsCounted} of the {years}{' '}
                years you told us)
              </>
            )}
            . Here is how that adds up:
          </Text>
          <div className="overflow-x-auto rounded-sm bg-grey-10 p-4 text-center font-mono text-body-sm">
            <div className="inline-grid grid-cols-[auto_auto_auto_auto_auto_auto_auto_auto_auto] items-center gap-x-2 gap-y-2 text-left">
              {tier1Years > 0 && (
                <TierRow
                  multiplier={weeksPerYear.tier1}
                  pay={tier1Pay}
                  weekly={avgWeekly}
                  years={tier1Years}
                />
              )}
              {tier2Years > 0 && (
                <TierRow
                  multiplier={weeksPerYear.tier2}
                  pay={tier2Pay}
                  weekly={avgWeekly}
                  years={tier2Years}
                />
              )}
              {tier3Years > 0 && (
                <TierRow
                  multiplier={weeksPerYear.tier3}
                  pay={tier3Pay}
                  weekly={avgWeekly}
                  years={tier3Years}
                />
              )}
              <span className="col-span-9 mt-1 border-black-00 border-t pt-2 text-right">
                <span className="mr-2 text-grey-70">Total =</span>
                <strong>{money(severance)}</strong>
              </span>
            </div>
          </div>
        </div>
      </ShowHide>

      {years > maxYearsCounted && (
        <Text as="p" className="text-grey-70" size="body-sm">
          Under the Severance Payments Act, only the most recent{' '}
          {maxYearsCounted} years of service are counted.
        </Text>
      )}

      <Heading as="h2">What happens after you file</Heading>
      <ol className="list-decimal space-y-2 pl-7">
        <li>NIS writes to your employer on your behalf.</li>
        <li>
          Once your claim is approved, NIS sends you a letter by a{' '}
          <strong>registered post</strong>.
        </li>
        <li>
          You pay a <strong>BDS$4.65</strong> postage fee for the registered
          letter.
        </li>
        <li>
          You have <strong>30 days</strong> to respond to the letter.
        </li>
        <li>
          Return the <strong>registered pink slip</strong> from the post office,
          together with a copy of the letter, before the 30 days are up.
        </li>
      </ol>

      <div className="border-yellow-80 border-l-4 bg-yellow-10 p-4">
        <Text as="p" size="body">
          <strong>Keep your pink slip safe</strong>
        </Text>
        <Text as="p" className="mt-2" size="body">
          If the pink slip is lost, damaged, stolen, or misplaced, you will have
          to restart the entire severance process from the beginning.
        </Text>
      </div>
    </>
  )
}

function GapWeeksExample({
  entitledWeeks,
  rawWeekly,
  severance,
}: {
  entitledWeeks: number
  rawWeekly: number
  severance: number
}) {
  const gapWeeks = 8
  const workedWeeks = 104 - gapWeeks
  const exampleAvg = (rawWeekly * workedWeeks) / 104
  const exampleSeverance = entitledWeeks * exampleAvg

  return (
    <div className="border-yellow-80 border-l-4 bg-yellow-10 p-4">
      <Text as="p" size="body">
        <strong>Why this is only an estimate</strong>
      </Text>
      <Text as="p" className="mt-2" size="body">
        NIS divides by 104 weeks no matter what. If you had weeks in the last 2
        years where you did not work, or were on lay-off, short-time, sick
        leave, or unpaid leave, those weeks still count as part of the 104. They
        will pull your real average down.
      </Text>
      <Text as="p" className="mt-2" size="body">
        This calculator assumes you earned your stated pay every week for the
        full 2 years. Your actual payout may be lower if there were gaps.
      </Text>

      {rawWeekly > 0 && (
        <div className="mt-4">
          <Text as="p" size="body">
            <strong>For example</strong>, if {gapWeeks} of your last 104 weeks
            had no pay (say you took unpaid sick leave after an injury):
          </Text>
          <Text as="p" className="mt-3 text-grey-70" size="body-sm">
            Each square is one week.
          </Text>
          <div className="mt-2 space-y-3">
            {[0, 1].map((yearIdx) => (
              <div key={yearIdx}>
                <Text as="p" className="mb-1 text-grey-70" size="body-sm">
                  {yearIdx === 0 ? '2 years ago' : 'Last year'}
                </Text>
                <div className="flex flex-wrap gap-1">
                  {Array.from({ length: 52 }).map((_, w) => {
                    const weekIndex = yearIdx * 52 + w
                    const isGap = weekIndex < gapWeeks
                    return (
                      <span
                        aria-hidden="true"
                        className={
                          isGap
                            ? 'h-3 w-3 rounded-xs bg-red-80'
                            : 'h-3 w-3 rounded-xs bg-green-80'
                        }
                        key={weekIndex}
                      />
                    )
                  })}
                </div>
              </div>
            ))}
          </div>
          <dl className="mt-4 flex flex-wrap gap-x-6 gap-y-2">
            <div className="flex items-center gap-2">
              <span
                aria-hidden="true"
                className="h-4 w-4 shrink-0 rounded-xs bg-green-80"
              />
              <dt className="sr-only">Worked</dt>
              <dd>
                <strong>{workedWeeks} weeks</strong>{' '}
                <span className="text-grey-70">worked</span>
              </dd>
            </div>
            <div className="flex items-center gap-2">
              <span
                aria-hidden="true"
                className="h-4 w-4 shrink-0 rounded-xs bg-red-80"
              />
              <dt className="sr-only">No pay</dt>
              <dd>
                <strong>{gapWeeks} weeks</strong>{' '}
                <span className="text-grey-70">no pay</span>
              </dd>
            </div>
          </dl>
          <div className="mt-3 rounded-sm bg-white-00 p-3 text-center font-mono text-sm">
            <div>
              ({workedWeeks} × {money(rawWeekly)}) + ({gapWeeks} × {money(0)})
            </div>
            <div className="mt-1">= {money(rawWeekly * workedWeeks)} ÷ 104</div>
            <div className="mt-1">
              = <strong>{money(exampleAvg)} a week</strong> (instead of{' '}
              {money(rawWeekly)})
            </div>
            <div className="mt-2 border-grey-20 border-t pt-2">
              Severance would be <strong>{money(exampleSeverance)}</strong>, not{' '}
              {money(severance)}.
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function TierRow({
  multiplier,
  pay,
  weekly,
  years,
}: {
  multiplier: number
  pay: number
  weekly: number
  years: number
}) {
  return (
    <>
      <span className="text-right">{money(weekly)}</span>
      <span className="text-grey-70">×</span>
      <span className="text-right">{multiplier}</span>
      <span className="text-grey-70">weeks</span>
      <span className="text-grey-70">×</span>
      <span className="text-right">{years}</span>
      <span className="text-grey-70">{years === 1 ? 'year' : 'years'}</span>
      <span className="text-grey-70">=</span>
      <span className="text-right font-bold">{money(pay)}</span>
    </>
  )
}
