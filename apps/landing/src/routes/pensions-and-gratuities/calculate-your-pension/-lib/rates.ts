import { createServerFn } from '@tanstack/react-start'
import { fetchCollectionRecords } from '@/lib/api-v2-collections'
import type { RecordValue } from '@/lib/api-v2-collections'
import { apiV2Base, landingToken } from '@/lib/api-v2-page'
import { DEFAULT_PENSION_RATES } from './compute'
import type { PensionRates } from './compute'

/**
 * The calculator's rates, read from api_v2's `pension-rates` collection at
 * request time (#4071, ADR 0140), so a rate an officer changes in editor_v2
 * changes the result with no deploy. One record per rate: `key`, `label` and
 * a number `value`.
 *
 * The fallback is ADR 0140's: the citizen never sees an error.
 * - api_v2 unset: the in-code rates (`DEFAULT_PENSION_RATES`).
 * - The collection missing (not imported yet), or the read failing: the
 *   in-code rates, with a warning.
 * - A record missing, or its value not a usable number: that rate's in-code
 *   value, with a warning.
 */

const PENSION_RATES_COLLECTION = 'pension-rates'

/** Each rate's record key in the collection. */
export const RATE_KEYS: Record<keyof PensionRates, string> = {
  maxPensionableMonths: 'max-pensionable-months',
  serviceWarningMonths: 'service-warning-months',
  reducedPensionFraction: 'reduced-pension-fraction',
  gratuityMultiplier: 'gratuity-multiplier',
}

/** Rates that count months, so must be whole numbers. */
const MONTHS: ReadonlySet<keyof PensionRates> = new Set([
  'maxPensionableMonths',
  'serviceWarningMonths',
])

/**
 * A number the calculation can use: finite and above 0, a whole number of
 * months for a month rate, and a share no more than 1.
 */
function usable(
  rate: keyof PensionRates,
  value: RecordValue | undefined,
): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value > 0 &&
    (!MONTHS.has(rate) || Number.isInteger(value)) &&
    (rate !== 'reducedPensionFraction' || value <= 1)
  )
}

function warn(detail: Record<string, unknown>) {
  console.warn(
    JSON.stringify({
      event: 'pension_rates_fallback',
      level: 'warn',
      ...detail,
    }),
  )
}

/** The rates the records hold, each one missing or unusable replaced by its in-code value. */
export function pensionRates(
  records: Array<{ record_key: string; data: Record<string, RecordValue> }>,
): PensionRates {
  const values = new Map(records.map((row) => [row.record_key, row.data.value]))
  const rates = { ...DEFAULT_PENSION_RATES }
  for (const rate of Object.keys(RATE_KEYS) as Array<keyof PensionRates>) {
    const record = RATE_KEYS[rate]
    const value = values.get(record)
    if (usable(rate, value)) rates[rate] = value
    else warn({ reason: values.has(record) ? 'invalid' : 'missing', record })
  }
  return rates
}

/** The collection's rates, or the in-code ones when api_v2 is unset or the read misses. */
export async function resolvePensionRates(
  base: string | null,
  fetchImpl: typeof fetch = fetch,
  landingToken?: string,
): Promise<PensionRates> {
  if (!base) return DEFAULT_PENSION_RATES
  const body = await fetchCollectionRecords(
    base,
    PENSION_RATES_COLLECTION,
    fetchImpl,
    landingToken,
  )
  if (body) return pensionRates(body.records)
  // Missing or failed: the reader has logged a failure's own line already.
  warn({ reason: 'unavailable', collection: PENSION_RATES_COLLECTION })
  return DEFAULT_PENSION_RATES
}

/** Server function: `resolvePensionRates` against the configured api_v2. */
export const getPensionRates = createServerFn().handler(() =>
  resolvePensionRates(apiV2Base(), fetch, landingToken()),
)
