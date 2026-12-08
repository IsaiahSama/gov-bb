import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { apiV2Base, landingToken } from '@/lib/api-v2-page'
import { readPublic } from '@/lib/api-v2-reader'
import { DEFAULT_SEVERANCE_RATES } from './compute'
import type { InsurableCeiling, SeveranceRates } from './compute'

/**
 * The calculator's rates, read from api_v2's `severance-rates` collection at
 * request time (#4070, ADR 0140), so a rate changed in editor_v2 is used with
 * no deploy. Each record is one rate: `key`, `label` and a `number` `value`.
 *
 * - api_v2 unset: the in-code rates (`DEFAULT_SEVERANCE_RATES`).
 * - The collection is not there (404, not imported yet): the in-code rates,
 *   and a warning.
 * - A record missing, or not a positive number: the in-code value for that
 *   rate, and a warning naming it.
 * - Year rates that aren't whole numbers with tier 1 < tier 2 <= the most
 *   years counted: the in-code year rates, all three, and a warning.
 * - Any other failed read (a 5xx, timeout, network error, malformed body,
 *   rejected request or open breaker): the in-code rates, with no error page
 *   (ADR 0140). `readPublic` logs the reason (an open breaker logs once, when
 *   it trips).
 *
 * A year's insurable earnings ceiling an editor adds (both its `weekly` and
 * `monthly` records) is used for that year with no code change.
 */

export const SEVERANCE_RATES_COLLECTION = 'severance-rates'

/** Only what this reads of `GET /collections/:key/records`; each value is checked below. */
const Records = z.object({
  records: z.array(
    z.object({
      record_key: z.string(),
      data: z.record(z.string(), z.unknown()),
    }),
  ),
})

/** The rates as the collection's records hold them: value by record key. */
export function rateRecords(rates: SeveranceRates): Record<string, number> {
  const records: Record<string, number> = {
    'max-years-counted': rates.maxYearsCounted,
    'tier-1-last-year': rates.tierBoundaries.tier1,
    'tier-2-last-year': rates.tierBoundaries.tier2,
    'tier-1-weeks-per-year': rates.weeksPerYear.tier1,
    'tier-2-weeks-per-year': rates.weeksPerYear.tier2,
    'tier-3-weeks-per-year': rates.weeksPerYear.tier3,
  }
  for (const [year, { weekly, monthly }] of Object.entries(
    rates.insurableCeilings,
  )) {
    records[`insurable-ceiling-${year}-weekly`] = weekly
    records[`insurable-ceiling-${year}-monthly`] = monthly
  }
  return records
}

/** A ceiling record's key: its year and which of the two it is. */
const CEILING_KEY = /^insurable-ceiling-(\d{4})-(?:weekly|monthly)$/

/** `rateRecords` the other way: a year's ceiling needs both its records. */
function fromRateRecords(values: Record<string, number>): SeveranceRates {
  const insurableCeilings: Record<number, InsurableCeiling> = {}
  for (const key of Object.keys(values)) {
    const year = CEILING_KEY.exec(key)?.[1]
    const weekly = values[`insurable-ceiling-${year}-weekly`]
    const monthly = values[`insurable-ceiling-${year}-monthly`]
    if (year && weekly !== undefined && monthly !== undefined)
      insurableCeilings[Number(year)] = { weekly, monthly }
  }
  return {
    insurableCeilings,
    maxYearsCounted: values['max-years-counted'],
    tierBoundaries: {
      tier1: values['tier-1-last-year'],
      tier2: values['tier-2-last-year'],
    },
    weeksPerYear: {
      tier1: values['tier-1-weeks-per-year'],
      tier2: values['tier-2-weeks-per-year'],
      tier3: values['tier-3-weeks-per-year'],
    },
  }
}

function warn(detail: Record<string, unknown>) {
  console.warn(
    JSON.stringify({
      event: 'api_v2_collection_fallback',
      level: 'warn',
      collection: SEVERANCE_RATES_COLLECTION,
      ...detail,
    }),
  )
}

/** The collection's rates, each one it can't give replaced by its in-code value. */
export async function resolveSeveranceRates(
  base: string | null,
  fetchImpl: typeof fetch = fetch,
  token?: string,
): Promise<SeveranceRates> {
  if (!base) return DEFAULT_SEVERANCE_RATES
  const result = await readPublic(
    base,
    `/collections/${SEVERANCE_RATES_COLLECTION}/records`,
    Records,
    fetchImpl,
    token,
  )
  if (result.kind === 'miss') {
    if (result.reason === 'not_found') warn({ reason: 'not_found' })
    return DEFAULT_SEVERANCE_RATES
  }

  const stored = new Map(
    result.value.records.map((record) => [
      record.record_key,
      record.data.value,
    ]),
  )
  const defaults = rateRecords(DEFAULT_SEVERANCE_RATES)
  // The in-code rates, and both records of any year's ceiling an editor added.
  const keys = new Set(Object.keys(defaults))
  for (const key of stored.keys()) {
    const year = CEILING_KEY.exec(key)?.[1]
    if (!year) continue
    keys.add(`insurable-ceiling-${year}-weekly`)
    keys.add(`insurable-ceiling-${year}-monthly`)
  }
  const values: Record<string, number> = {}
  const fellBack: string[] = []
  for (const key of keys) {
    const value = stored.get(key)
    if (typeof value === 'number' && Number.isFinite(value) && value > 0)
      values[key] = value
    else {
      fellBack.push(key)
      if (key in defaults) values[key] = defaults[key]
    }
  }
  if (fellBack.length) warn({ reason: 'invalid_record', records: fellBack })

  const rates = fromRateRecords(values)
  const { maxYearsCounted, tierBoundaries } = rates
  const { tier1, tier2 } = tierBoundaries
  if (
    ![maxYearsCounted, tier1, tier2].every(Number.isInteger) ||
    !(tier1 < tier2 && tier2 <= maxYearsCounted)
  ) {
    warn({
      reason: 'inconsistent_years',
      records: ['max-years-counted', 'tier-1-last-year', 'tier-2-last-year'],
    })
    rates.maxYearsCounted = DEFAULT_SEVERANCE_RATES.maxYearsCounted
    rates.tierBoundaries = DEFAULT_SEVERANCE_RATES.tierBoundaries
  }
  return rates
}

/** Server function: `resolveSeveranceRates` against the configured api_v2. */
export const getSeveranceRates = createServerFn().handler(() =>
  resolveSeveranceRates(apiV2Base(), fetch, landingToken()),
)
