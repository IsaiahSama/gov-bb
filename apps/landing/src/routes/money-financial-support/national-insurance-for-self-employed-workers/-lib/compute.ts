/**
 * Coverage estimator for self-employed / gig workers contributing to National
 * Insurance (NIS) voluntarily.
 *
 * Ported from the `self-employed-nis` prototype (govtech-bb/self-employed-nis,
 * PR #86, `check.html`). This file re-implements the prototype's "lean
 * estimator" business logic as pure functions; the UI is re-expressed with the
 * GovBB Design System in `../-ui/CoverageCalculator.tsx`.
 *
 * ─────────────────────────────────────────────────────────────────────────
 * UNVERIFIED FIGURES — the numbers in `NIS` below are the prototype's
 * placeholders. Every rate, ceiling, minimum and fixed grant must be confirmed
 * by the NIS Self-Employed Unit before this tool leaves `preview`. They are
 * isolated in this one block so a single edit swaps them once NIS signs off.
 * With api_v2 configured, the calculator reads them from its `nis-rates` data
 * collection instead (#4072, `./rates.ts`), so an editor can change one in
 * editor_v2 with no deploy; these are then the fallback for a record that is
 * missing or isn't a valid number.
 * Sources cited by the prototype: nis.gov.bb benefit pages + NISSS meeting
 * 2026-06-02 (self-employed rate 17.25% incl. RNR; benefits are a share of
 * insurable earnings, not of the contribution; max insurable $5,360/month).
 * ─────────────────────────────────────────────────────────────────────────
 */

export const NIS = {
  /** Self-employed contribution rate (includes RNR). */
  SE_RATE: 0.1725,
  /** Most NIS can insure per month; earnings above this do not raise benefits. */
  MAX_MONTHLY_INSURABLE: 5360,
  /** A full year of contributions needs at least this much. */
  MIN_ANNUAL_CONTRIBUTION: 1200,
  // Replacement rates — share of insurable earnings.
  SICKNESS_RATE: 2 / 3, // 66⅔%
  MATERNITY_RATE: 1.0, // 100%
  PATERNITY_RATE: 1.0, // 100%
  INVALIDITY_RATE: 0.4, // 40% of average insurable earnings
  /** Floor for the invalidity pension, per week. */
  INVALIDITY_MIN_WEEKLY: 254,
  // Fixed amounts.
  FUNERAL_GRANT: 2220,
  CHILD_GRANT: 1280,
  // Durations / ages (used in result copy).
  SICKNESS_MAX_WEEKS: 26,
  PATERNITY_WEEKS: 3,
  PENSIONABLE_AGE: 67,
  // The two suggested amounts to compare: a share of monthly earnings, rounded
  // to $10, with a floor. The third, the minimum, is the minimum annual
  // contribution spread over 12 months.
  MODERATE_FLOOR: 150,
  MODERATE_SHARE: 0.1,
  STRONGER_FLOOR: 225,
  STRONGER_SHARE: 0.15,
} as const

/** The rates the calculator works from: `NIS`, or api_v2's `nis-rates`. */
export type NisRates = { readonly [K in keyof typeof NIS]: number }

export const Tier = {
  Minimum: 'minimum',
  Moderate: 'moderate',
  Stronger: 'stronger',
} as const
export type Tier = (typeof Tier)[keyof typeof Tier]

export interface EarningsInputs {
  /** Take-home earnings in a good month (BDS$). */
  goodMonth: number
  /** Take-home earnings in a slow month (BDS$). */
  slowMonth: number
  /** How many good months in a typical year (1–12). */
  goodMonthsPerYear: number
}

export interface BenefitEstimate {
  monthlyContribution: number
  annualContribution: number
  monthlyInsurable: number
  weeklyInsurable: number
  sicknessWeekly: number
  maternityWeekly: number
  paternityWeekly: number
  invalidityWeekly: number
  pensionWeekly: number
  survivorsWeekly: number
  funeralGrant: number
  childGrant: number
}

/**
 * A valid seasonality answer, else a neutral fallback of 6 (half the year).
 * The UI validates 1–12 before this runs; the fallback only covers a
 * programmatic call with a bad value.
 */
export function goodMonthsValue(goodMonthsPerYear: number): number {
  return Number.isInteger(goodMonthsPerYear) &&
    goodMonthsPerYear >= 1 &&
    goodMonthsPerYear <= 12
    ? goodMonthsPerYear
    : 6
}

/** Yearly income implied by the good/slow split. */
export function annualIncome(e: EarningsInputs): number {
  const gm = goodMonthsValue(e.goodMonthsPerYear)
  return e.goodMonth * gm + e.slowMonth * (12 - gm)
}

/** Average monthly income across the year. */
export function monthlyAverage(e: EarningsInputs): number {
  return annualIncome(e) / 12
}

/**
 * The monthly contribution that reaches the maximum insurable earnings. Paying
 * more than this buys no extra benefit (insurable earnings — and so every
 * benefit — are pinned at the ceiling), so the Stronger suggestion never
 * exceeds it.
 */
export function maxUsefulMonthlyContribution(rates: NisRates = NIS): number {
  return rates.MAX_MONTHLY_INSURABLE * rates.SE_RATE
}

/**
 * Suggested monthly contribution for each tier, derived from average earnings.
 * Minimum is the minimum annual contribution over 12 months; moderate/stronger
 * are a share of the monthly average, rounded to the nearest $10, with their
 * own floors.
 *
 * Earnings above the insurable ceiling don't raise benefits, so above it:
 * Moderate is computed from earnings capped at the ceiling (a sensible medium
 * amount, not the ceiling-equivalent itself), while Stronger is capped at
 * {@link maxUsefulMonthlyContribution} — the most that reaches full insurable
 * earnings. So a high earner still sees a spread of options rather than two
 * tiers pinned at the same figure.
 */
export function suggestedContributions(
  e: EarningsInputs,
  rates: NisRates = NIS,
): Record<Tier, number> {
  const monthlyAvg = monthlyAverage(e)
  const moderateBasis = Math.min(monthlyAvg, rates.MAX_MONTHLY_INSURABLE)
  return {
    [Tier.Minimum]: rates.MIN_ANNUAL_CONTRIBUTION / 12,
    [Tier.Moderate]: Math.max(
      rates.MODERATE_FLOOR,
      Math.round((moderateBasis * rates.MODERATE_SHARE) / 10) * 10,
    ),
    [Tier.Stronger]: Math.min(
      maxUsefulMonthlyContribution(rates),
      Math.max(
        rates.STRONGER_FLOOR,
        Math.round((monthlyAvg * rates.STRONGER_SHARE) / 10) * 10,
      ),
    ),
  }
}

/** The chosen tier's monthly contribution. */
export function monthlyContributionFor(
  e: EarningsInputs,
  tier: Tier,
  rates: NisRates = NIS,
): number {
  return suggestedContributions(e, rates)[tier]
}

/** Annual contribution → monthly insurable earnings (capped at the ceiling). */
export function monthlyInsurableFromContribution(
  annualContribution: number,
  rates: NisRates = NIS,
): number {
  const raw = annualContribution / rates.SE_RATE / 12
  return Math.min(rates.MAX_MONTHLY_INSURABLE, raw)
}

/** Monthly insurable earnings → weekly insurable earnings. */
export function weeklyInsurableFromMonthly(monthly: number): number {
  return (monthly * 12) / 52
}

/**
 * The benefit estimate for a chosen contribution tier. Every weekly benefit is
 * a share of insurable earnings, which come from the contribution — not the
 * user's raw earnings — so a bigger contribution buys bigger benefits.
 */
export function estimateBenefits(
  e: EarningsInputs,
  tier: Tier,
  rates: NisRates = NIS,
): BenefitEstimate {
  const monthlyContribution = monthlyContributionFor(e, tier, rates)
  const annualContribution = monthlyContribution * 12
  const monthlyInsurable = monthlyInsurableFromContribution(
    annualContribution,
    rates,
  )
  const weeklyInsurable = weeklyInsurableFromMonthly(monthlyInsurable)

  return {
    monthlyContribution,
    annualContribution,
    monthlyInsurable,
    weeklyInsurable,
    sicknessWeekly: weeklyInsurable * rates.SICKNESS_RATE,
    maternityWeekly: weeklyInsurable * rates.MATERNITY_RATE,
    paternityWeekly: weeklyInsurable * rates.PATERNITY_RATE,
    invalidityWeekly: Math.max(
      rates.INVALIDITY_MIN_WEEKLY,
      weeklyInsurable * rates.INVALIDITY_RATE,
    ),
    pensionWeekly: weeklyInsurable * rates.INVALIDITY_RATE,
    // Survivors' benefit shares the pension-rate amount among dependants.
    survivorsWeekly: weeklyInsurable * rates.INVALIDITY_RATE,
    funeralGrant: rates.FUNERAL_GRANT,
    childGrant: rates.CHILD_GRANT,
  }
}
