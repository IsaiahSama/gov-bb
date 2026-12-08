import {
  Button,
  ButtonGroup,
  ErrorSummary,
  Heading,
  Input,
  Link,
  Select,
  ServiceHeading,
  Text,
} from '@govtech-bb/react'
import { useNavigate } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { trackEvent } from '@/lib/analytics'
import { money } from '@/lib/money'
import { calculatePension } from '../-lib/compute'
import type { PensionEstimate, PensionRates } from '../-lib/compute'

const SERVICE_PATH_SPLAT = 'pensions-and-gratuities/calculate-your-pension'
const ABOUT_URL =
  '/pensions-and-gratuities/calculate-your-pension/about-government-pensions'

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]

const monthYear = (month: number, year: number) =>
  `${MONTH_NAMES[month - 1] ?? ''} ${year}`

function ResultCard({
  label,
  value,
  tone,
}: {
  label: string
  value: string
  tone: 'teal' | 'green'
}) {
  const toneClasses =
    tone === 'green'
      ? 'border-green-80 bg-green-10 text-green-80'
      : 'border-teal-80 bg-teal-10 text-teal-80'
  return (
    <div className={`rounded-sm border-l-4 px-4 py-3 ${toneClasses}`}>
      <p className="text-grey-70 text-sm">{label}</p>
      <p className="font-bold text-body-lg">{value}</p>
    </div>
  )
}

interface FieldErrors {
  startMonth?: string
  startYear?: string
  endMonth?: string
  endYear?: string
  nopayMonths?: string
  salary?: string
}

/** A share as a percentage, without float noise: 0.75 → 75. */
const percent = (share: number) => Number((share * 100).toFixed(2))

/** Months as years, to one decimal place: 120 → 10, 126 → 10.5. */
const years = (months: number) => Number((months / 12).toFixed(1))

export function PensionCalculator({ rates }: { rates: PensionRates }) {
  const navigate = useNavigate()
  const [startMonth, setStartMonth] = useState('')
  const [startYear, setStartYear] = useState('')
  const [endMonth, setEndMonth] = useState('')
  const [endYear, setEndYear] = useState('')
  const [nopayMonths, setNopayMonths] = useState('')
  const [salary, setSalary] = useState('')
  const [errors, setErrors] = useState<FieldErrors>({})
  const [estimate, setEstimate] = useState<PensionEstimate | null>(null)
  const errorSummaryRef = useRef<HTMLDivElement>(null)
  const resultsRef = useRef<HTMLDivElement>(null)

  // Move focus to the results region when an estimate appears, so screen-reader
  // and keyboard users are taken to (and hear) the new results after the form
  // is swapped out.
  useEffect(() => {
    if (estimate) resultsRef.current?.focus()
  }, [estimate])

  // One step view each time the form is shown: the ref survives StrictMode's
  // second effect run. The results send tool-result instead.
  const view = estimate ? 'result' : 'form'
  const viewed = useRef<typeof view | null>(null)
  useEffect(() => {
    if (viewed.current === view) return
    viewed.current = view
    if (view === 'form') {
      trackEvent('tool-step-view', { tool: 'pension-calculator', step: 'form' })
    }
  }, [view])

  const trackAbout = () =>
    trackEvent('tool-action', { tool: 'pension-calculator', action: 'about' })

  function validate(): FieldErrors {
    const startYearVal = startYear.trim()
    const endYearVal = endYear.trim()
    const nopayVal = nopayMonths.trim()
    const salaryVal = salary.trim()
    const next: FieldErrors = {}

    const startYearIsNum = /^\d+$/.test(startYearVal)
    const endYearIsNum = /^\d+$/.test(endYearVal)
    const startYearNum = Number.parseInt(startYearVal, 10)
    const endYearNum = Number.parseInt(endYearVal, 10)

    if (!startMonth) next.startMonth = 'Select the month you started'
    if (!startYearVal) {
      next.startYear = 'Enter the year you started pensionable service'
    } else if (!startYearIsNum || startYearNum < 1900 || startYearNum > 2100) {
      next.startYear =
        'Enter the start year as a 4-digit year between 1900 and 2100, for example 1995'
    }

    if (!endMonth) next.endMonth = 'Select the month you stopped or will retire'
    if (!endYearVal) {
      next.endYear = 'Enter the year you stopped or will retire'
    } else if (!endYearIsNum || endYearNum < 1900 || endYearNum > 2100) {
      next.endYear =
        'Enter the end year as a 4-digit year between 1900 and 2100, for example 2020'
    }

    // Compare the full start/end dates (year and month) once both are valid.
    const datesOk =
      startMonth &&
      endMonth &&
      startYearIsNum &&
      endYearIsNum &&
      !next.startYear &&
      !next.endYear
    const startAbs = startYearNum * 12 + Number.parseInt(startMonth, 10)
    const endAbs = endYearNum * 12 + Number.parseInt(endMonth, 10)
    if (datesOk && endAbs <= startAbs) {
      next.endYear = 'The date you stopped must be after the date you started'
    }

    if (nopayVal) {
      if (!/^\d+$/.test(nopayVal)) {
        next.nopayMonths =
          'Enter the months of no-pay leave as a whole number, for example 6, or leave it blank'
      } else if (
        datesOk &&
        endAbs > startAbs &&
        Number.parseInt(nopayVal, 10) >= endAbs - startAbs
      ) {
        next.nopayMonths =
          'Your no-pay leave must be less than your total months of service'
      }
    }

    if (!salaryVal) {
      next.salary = 'Enter your last annual salary'
    } else {
      const cleanedSalary = salaryVal.replace(/,/g, '')
      const salaryNum = Number.parseFloat(cleanedSalary)
      if (
        !/^\d+(\.\d+)?$/.test(cleanedSalary) ||
        !Number.isFinite(salaryNum) ||
        salaryNum <= 0
      ) {
        next.salary =
          'Enter your last annual salary as an amount greater than 0, for example 60000'
      }
    }

    return next
  }

  function calculate() {
    const found = validate()
    setErrors(found)

    if (Object.keys(found).length > 0) {
      // "required" when a field with an error was left empty, else "format".
      // Never the dates or salary themselves.
      const values = {
        startMonth,
        startYear,
        endMonth,
        endYear,
        nopayMonths,
        salary,
      }
      const missing = (Object.keys(found) as Array<keyof FieldErrors>).some(
        (field) => !values[field].trim(),
      )
      trackEvent('tool-error', {
        tool: 'pension-calculator',
        step: 'form',
        error: missing ? 'required' : 'format',
      })
      setEstimate(null)
      if (typeof window !== 'undefined') {
        window.requestAnimationFrame(() => {
          errorSummaryRef.current?.focus()
          errorSummaryRef.current?.scrollIntoView({
            behavior: 'smooth',
            block: 'start',
          })
        })
      }
      return
    }

    // The outcome only, never the estimate.
    trackEvent('tool-result', {
      tool: 'pension-calculator',
      outcome: 'estimated',
    })
    const nopayVal = nopayMonths.trim()
    setEstimate(
      calculatePension(
        {
          startMonth: Number.parseInt(startMonth, 10),
          startYear: Number.parseInt(startYear, 10),
          endMonth: Number.parseInt(endMonth, 10),
          endYear: Number.parseInt(endYear, 10),
          nopayMonths: nopayVal ? Number.parseInt(nopayVal, 10) : 0,
          salary: Number.parseFloat(salary.trim().replace(/,/g, '')),
        },
        rates,
      ),
    )

    if (typeof window !== 'undefined') window.scrollTo({ top: 0 })
  }

  // Return to the inputs with the entered answers preserved.
  function calculateAgain() {
    setEstimate(null)
    if (typeof window !== 'undefined') window.scrollTo({ top: 0 })
  }

  const errorItems = [
    errors.startMonth
      ? { label: errors.startMonth, href: '#start-month' }
      : null,
    errors.startYear ? { label: errors.startYear, href: '#start-year' } : null,
    errors.endMonth ? { label: errors.endMonth, href: '#end-month' } : null,
    errors.endYear ? { label: errors.endYear, href: '#end-year' } : null,
    errors.nopayMonths
      ? { label: errors.nopayMonths, href: '#nopay-months' }
      : null,
    errors.salary ? { label: errors.salary, href: '#salary' } : null,
  ].filter((e): e is { label: string; href: string } => e !== null)

  const monthOptions = (
    <>
      <option value="" />
      {MONTH_NAMES.map((m, i) => (
        <option key={m} value={String(i + 1)}>
          {m}
        </option>
      ))}
    </>
  )

  // ---- Results view -------------------------------------------------------
  if (estimate) {
    const {
      months,
      startMonth: sm,
      startYear: sy,
      endMonth: em,
      endYear: ey,
      nopayMonths: np,
      salary: sal,
    } = estimate
    const monthWord = (n: number) => `${n} month${n === 1 ? '' : 's'}`
    const span = `${monthYear(sm, sy)} to ${monthYear(em, ey)}`
    // months is capped in compute(); when the entered span is larger,
    // say so instead of showing a month count that contradicts the dates.
    const gross = ey * 12 + em - (sy * 12 + sm) - np
    const isCapped = gross > months
    const context = isCapped
      ? `Based on the maximum ${monthWord(months)} of pensionable service ` +
        `(capped from your ${span} service) and a last annual salary ` +
        `of ${money(sal)}.`
      : `Based on ${monthWord(months)} of pensionable service ` +
        `(${span}` +
        (np > 0 ? `, less ${monthWord(np)} of no-pay leave` : '') +
        `) and a last annual salary of ${money(sal)}.`

    return (
      <div className="govbb-width-container govbb-main-wrapper">
        <section
          aria-live="polite"
          className="flex flex-col gap-6 focus:outline-none md:w-2/3"
          ref={resultsRef}
          tabIndex={-1}
        >
          <ServiceHeading service="Calculate your Government pension">
            Your estimated pension
          </ServiceHeading>
          <Text as="p" className="text-grey-70" size="body-sm">
            {context}
          </Text>

          {estimate.serviceWarning && (
            <div className="border-yellow-80 border-l-4 bg-yellow-10 p-4">
              <Text as="p" size="body">
                <strong>You may not be entitled to a pension.</strong> Workers
                with fewer than {years(rates.serviceWarningMonths)} years (
                {rates.serviceWarningMonths} months) of pensionable service who
                leave during that period do not receive a pension. The figures
                below are shown for information only. Contact the PRC to confirm
                your entitlement before making any plans.
              </Text>
            </div>
          )}

          <Heading as="h2">Full pension</Heading>
          <Text as="p" size="body">
            You receive your full pension amount divided by 12 and paid monthly,
            plus a gratuity lump sum. Choose this if you want the highest
            possible monthly income in retirement.
          </Text>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <ResultCard
              label="Annual amount"
              tone="teal"
              value={money(estimate.fullAnnual)}
            />
            <ResultCard
              label="Monthly payment"
              tone="teal"
              value={money(estimate.fullMonthly)}
            />
          </div>

          <Heading as="h2">Reduced pension</Heading>
          <Text as="p" size="body">
            You receive {percent(rates.reducedPensionFraction)}% of your full
            pension paid monthly. The remaining{' '}
            {percent(1 - rates.reducedPensionFraction)}% is converted into a
            larger gratuity lump sum paid upfront. This may suit you if you want
            more money at the start of retirement — for example, to pay off a
            mortgage or cover immediate costs — and can manage on a lower
            monthly income.
          </Text>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <ResultCard
              label="Annual amount"
              tone="teal"
              value={money(estimate.reducedAnnual)}
            />
            <ResultCard
              label="Monthly payment"
              tone="teal"
              value={money(estimate.reducedMonthly)}
            />
          </div>

          <ResultCard
            label="Gratuity (lump sum)"
            tone="green"
            value={money(estimate.gratuity)}
          />

          <div className="mt-4">
            <Heading as="h2">How this estimate is calculated</Heading>
            <Text as="p" size="body">
              Your full annual pension:
            </Text>
            <p className="mt-2 border-blue-20 border-l-4 bg-blue-10 px-4 py-3">
              {monthWord(months)} ÷ {rates.maxPensionableMonths} × {money(sal)}{' '}
              = {money(estimate.fullAnnual)}
            </p>
            <Text as="p" size="body" className="mt-2">
              <Link
                href={`${ABOUT_URL}#how-your-pension-is-calculated`}
                onClick={trackAbout}
              >
                See how the reduced pension and gratuity are calculated
              </Link>
            </Text>
          </div>

          <Text as="p" className="text-grey-70" size="body-sm">
            These figures are estimates only. Contact the PRC to discuss which
            option suits your circumstances before you retire.
          </Text>

          <div>
            <Button onClick={calculateAgain} type="button" variant="secondary">
              Calculate again
            </Button>
          </div>

          <div className="mt-4 border-grey-20 border-t-2 pt-6">
            <Heading as="h2">Next steps</Heading>
            <Text as="p" size="body">
              Once you have your estimate and you are eligible and ready to
              retire, submit the following documents to your employer’s Human
              Resources department/division.
            </Text>
            <ul className="mt-2 list-disc space-y-2 pl-7">
              <li>Your letter of intent to retire</li>
              <li>Birth certificate</li>
              <li>
                Marriage certificate and/or decree absolute (if divorced), if/as
                applicable
              </li>
              <li>
                Valid Barbados Trident Card (or other valid national picture)
              </li>
              <li>Your completed Option Form (available from your employer)</li>
              <li>
                Banking information to facilitate direct deposit of pension
              </li>
            </ul>

            <Text as="p" className="mt-4" size="body">
              <strong>Important:</strong> You should commence your retirement
              process at least six months before your official retirement date.
            </Text>

            <div className="mt-4">
              <Heading as="h3">National Insurance (NIS) Pensions</Heading>
              <Text as="p" size="body">
                The National Insurance and Social Security Service (NISSS) can
                help you understand your National Insurance Old Age Contributory
                Pension entitlement alongside any government pension.
              </Text>
              <ul className="mt-2 list-disc space-y-2 pl-7">
                <li>
                  Phone:{' '}
                  <a
                    href="tel:+12464317400"
                    onClick={() =>
                      trackEvent('tool-action', {
                        tool: 'pension-calculator',
                        action: 'call',
                      })
                    }
                  >
                    431-7400
                  </a>{' '}
                  — Ext. 1802, 1803, 1808 or 1824
                </li>
              </ul>
            </div>
          </div>
        </section>
      </div>
    )
  }

  // ---- Form view ----------------------------------------------------------
  return (
    <div className="govbb-width-container govbb-main-wrapper">
      <div className="flex flex-col gap-6 md:w-2/3">
        {errorItems.length > 0 && (
          <ErrorSummary
            errors={errorItems}
            ref={errorSummaryRef}
            title="There is a problem"
          />
        )}
        <ServiceHeading service="Calculate your Government pension">
          Government Pension calculator
        </ServiceHeading>

        <div className="border-blue-20 border-l-4 bg-blue-10 p-4">
          <Text as="p" size="body">
            <strong>This calculator gives an estimate only.</strong> Your actual
            pension depends on information held by the People Resourcing and
            Compliance Directorate (PRC) and your last employer. Contact them to
            confirm your exact figures before making any decisions.
          </Text>
        </div>

        <form
          className="flex flex-col gap-6"
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            calculate()
          }}
        >
          <fieldset>
            <legend className="mb-1 font-bold">
              When you started pensionable service
            </legend>
            <Text as="p" className="text-grey-70" size="body-sm">
              The month and year you began the service that counts towards your
              pension.
            </Text>
            <div className="mt-2 flex flex-wrap items-start gap-s">
              <div className="w-[13rem]">
                <Select
                  error={errors.startMonth || undefined}
                  id="start-month"
                  label="Month"
                  onChange={(e) => setStartMonth(e.currentTarget.value)}
                  value={startMonth}
                >
                  {monthOptions}
                </Select>
              </div>
              <div className="w-[7rem]">
                <Input
                  error={errors.startYear || undefined}
                  id="start-year"
                  inputMode="numeric"
                  label="Year"
                  onInput={(e) => setStartYear(e.currentTarget.value)}
                  value={startYear}
                />
              </div>
            </div>
          </fieldset>

          <fieldset>
            <legend className="mb-1 font-bold">
              When you stopped or will retire
            </legend>
            <Text as="p" className="text-grey-70" size="body-sm">
              The month and year your pensionable service ends. If you have not
              retired yet, use your expected retirement date.
            </Text>
            <div className="mt-2 flex flex-wrap items-start gap-s">
              <div className="w-[13rem]">
                <Select
                  error={errors.endMonth || undefined}
                  id="end-month"
                  label="Month"
                  onChange={(e) => setEndMonth(e.currentTarget.value)}
                  value={endMonth}
                >
                  {monthOptions}
                </Select>
              </div>
              <div className="w-[7rem]">
                <Input
                  error={errors.endYear || undefined}
                  id="end-year"
                  inputMode="numeric"
                  label="Year"
                  onInput={(e) => setEndYear(e.currentTarget.value)}
                  value={endYear}
                />
              </div>
            </div>
          </fieldset>

          <Input
            className="max-w-[8rem]"
            description="Total months of no-pay leave you took during your service. These do not count towards your pension and will be subtracted."
            error={errors.nopayMonths || undefined}
            id="nopay-months"
            inputMode="numeric"
            label="Months of no-pay leave (optional)"
            onInput={(e) => setNopayMonths(e.currentTarget.value)}
            value={nopayMonths}
          />

          <Input
            className="max-w-[18rem]"
            description="Enter your gross annual salary in Barbados dollars. Do not include commas."
            error={errors.salary || undefined}
            id="salary"
            inputMode="decimal"
            label="Last annual salary (BDS$)"
            onInput={(e) => setSalary(e.currentTarget.value)}
            required
            value={salary}
          />

          <ButtonGroup>
            <Button
              onClick={() =>
                navigate({
                  to: '/$',
                  params: { _splat: SERVICE_PATH_SPLAT },
                })
              }
              type="button"
              variant="secondary"
            >
              Back
            </Button>
            <Button type="submit">Calculate pension</Button>
          </ButtonGroup>
        </form>

        <div className="mt-4 border-grey-20 border-t-2 pt-6">
          <Text as="p" size="body">
            <Link href={ABOUT_URL} onClick={trackAbout}>
              Learn how your pension is calculated
            </Link>
          </Text>
        </div>
      </div>
    </div>
  )
}
