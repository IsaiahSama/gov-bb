export const Reason = {
  Redundancy: 'redundancy',
  Disaster: 'disaster',
  Layoff: 'layoff',
  Death: 'death',
  Closure: 'closure',
  Other: 'other',
} as const
export type Reason = (typeof Reason)[keyof typeof Reason]

export const ReasonLabel: Record<Reason, string> = {
  [Reason.Redundancy]: 'My job was cut or made redundant',
  [Reason.Disaster]:
    'A fire, flood, hurricane, or other disaster damaged the workplace',
  [Reason.Layoff]: 'I was laid off (period of 6 months)',
  [Reason.Death]: 'Death of employer',
  [Reason.Closure]: 'Business closure or reconstruction',
  [Reason.Other]: 'None of these',
}

export const PayPeriod = { Weekly: 'weekly', Monthly: 'monthly' } as const
export type PayPeriod = (typeof PayPeriod)[keyof typeof PayPeriod]

export const Employment = { Yes: 'yes', No: 'no' } as const
export type Employment = (typeof Employment)[keyof typeof Employment]

export interface SeveranceInputs {
  employment: Employment
  reason: Reason
  startIso: string
  endIso: string
  period: PayPeriod
  simpleAvg: number
}

type IneligibleReason =
  | 'self-employed'
  | 'reason-not-covered'
  | 'under-two-years'

type SeveranceResult =
  | { kind: 'ineligible'; reason: IneligibleReason }
  | {
      kind: 'eligible'
      years: number
      avgWeekly: number
      entitledWeeks: number
      severance: number
      ceilingApplied: InsurableCeiling | null
    }

/** A year's insurable earnings ceiling, the most weekly pay the calculation uses. */
export interface InsurableCeiling {
  weekly: number
  monthly: number
}

/**
 * The rates the calculation uses. They are read from api_v2's
 * `severance-rates` collection (rates.ts, #4070); these are the in-code
 * defaults, used for any rate the collection can't give.
 */
export interface SeveranceRates {
  /** By the year employment ended. */
  insurableCeilings: Record<number, InsurableCeiling>
  maxYearsCounted: number
  /** The last year of service in tiers 1 and 2. Tier 3 runs to `maxYearsCounted`. */
  tierBoundaries: { tier1: number; tier2: number }
  /** Weeks of pay for each year of service in each tier. */
  weeksPerYear: { tier1: number; tier2: number; tier3: number }
}

export const DEFAULT_SEVERANCE_RATES: SeveranceRates = {
  insurableCeilings: {
    2026: { weekly: 1238, monthly: 5360 },
    2025: { weekly: 1219, monthly: 5280 },
    2024: { weekly: 1201, monthly: 5200 },
    2023: { weekly: 1182, monthly: 5120 },
    2022: { weekly: 1126, monthly: 4880 },
    2021: { weekly: 1128, monthly: 4880 },
    2020: { weekly: 1128, monthly: 4880 },
    2019: { weekly: 1112, monthly: 4820 },
    2018: { weekly: 1073, monthly: 4650 },
    2017: { weekly: 1073, monthly: 4650 },
    2016: { weekly: 1060, monthly: 4360 },
    2015: { weekly: 1060, monthly: 4360 },
  },
  maxYearsCounted: 33,
  tierBoundaries: { tier1: 10, tier2: 20 },
  weeksPerYear: { tier1: 2.5, tier2: 3.0, tier3: 3.5 },
}

export function ceilingFor(
  year: number,
  rates: SeveranceRates = DEFAULT_SEVERANCE_RATES,
): InsurableCeiling | null {
  return Object.hasOwn(rates.insurableCeilings, year)
    ? rates.insurableCeilings[year]
    : null
}

export function completeYears(startIso: string, endIso: string): number {
  const s = new Date(startIso)
  const e = new Date(endIso)
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime()) || e <= s) {
    return 0
  }
  let years = e.getFullYear() - s.getFullYear()
  const anniversary = new Date(e.getFullYear(), s.getMonth(), s.getDate())
  if (e < anniversary) years--
  return Math.max(years, 0)
}

export function avgWeeklyFromSimple(
  amount: number,
  period: PayPeriod,
  endYear: number | null,
  rates: SeveranceRates = DEFAULT_SEVERANCE_RATES,
): { weekly: number; ceilingApplied: boolean } {
  if (!Number.isFinite(amount) || amount <= 0) {
    return { weekly: 0, ceilingApplied: false }
  }
  const weekly = period === PayPeriod.Monthly ? (amount * 12) / 52 : amount
  const ceiling = endYear !== null ? ceilingFor(endYear, rates) : null
  if (ceiling && weekly > ceiling.weekly) {
    return { weekly: ceiling.weekly, ceilingApplied: true }
  }
  return { weekly, ceilingApplied: false }
}

export function tieredWeeks(
  yearsOfService: number,
  rates: SeveranceRates = DEFAULT_SEVERANCE_RATES,
): number {
  const { maxYearsCounted, tierBoundaries, weeksPerYear } = rates
  const counted = Math.min(Math.max(yearsOfService, 0), maxYearsCounted)
  let weeks = 0
  for (let i = 1; i <= counted; i++) {
    weeks +=
      i <= tierBoundaries.tier1
        ? weeksPerYear.tier1
        : i <= tierBoundaries.tier2
          ? weeksPerYear.tier2
          : weeksPerYear.tier3
  }
  return weeks
}

export function calculateSeverance(
  input: SeveranceInputs,
  rates: SeveranceRates = DEFAULT_SEVERANCE_RATES,
): SeveranceResult {
  if (input.employment === Employment.Yes) {
    return { kind: 'ineligible', reason: 'self-employed' }
  }
  if (input.reason === Reason.Other) {
    return { kind: 'ineligible', reason: 'reason-not-covered' }
  }

  const years = completeYears(input.startIso, input.endIso)
  if (years < 2) {
    return { kind: 'ineligible', reason: 'under-two-years' }
  }

  const endYear = Number.parseInt(input.endIso.slice(0, 4), 10)
  const { weekly: avgWeekly, ceilingApplied } = avgWeeklyFromSimple(
    input.simpleAvg,
    input.period,
    Number.isFinite(endYear) ? endYear : null,
    rates,
  )
  const entitledWeeks = tieredWeeks(years, rates)
  const severance = avgWeekly * entitledWeeks
  const ceiling = ceilingApplied ? ceilingFor(endYear, rates) : null

  return {
    kind: 'eligible',
    years,
    avgWeekly,
    entitledWeeks,
    severance,
    ceilingApplied: ceiling,
  }
}
