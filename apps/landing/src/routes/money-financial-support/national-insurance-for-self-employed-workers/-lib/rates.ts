import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { apiV2Base, landingToken } from '@/lib/api-v2-page'
import { readPublic } from '@/lib/api-v2-reader'
import { NIS } from './compute'
import type { NisRates } from './compute'

/**
 * The calculator's rates, read from api_v2's `nis-rates` data collection at
 * request time (#4072, ADR 0140), so a rate changed in editor_v2 changes the
 * estimate with no deploy. The calculation stays in `./compute.ts`.
 *
 * - api_v2 not configured: the in-code `NIS`, as before.
 * - The collection is not there (404, not imported yet): `NIS`, with a warning.
 * - A record missing, or whose value isn't valid (see `isValid`): that
 *   rate's `NIS` value, with a warning. The other records still apply.
 * - Any other failed read: an error, so the visitor gets the error page
 *   rather than an estimate from rates an editor may have changed.
 */

export const NIS_RATES_COLLECTION = 'nis-rates'

/** A rate's record key: its name in `NIS`, in lowercase with hyphens. */
export const recordKey = (name: keyof NisRates): string =>
  name.toLowerCase().replaceAll('_', '-')

// Values are checked one by one below, so one bad value costs only its rate.
const Records = z.object({
  records: z.array(
    z.object({
      record_key: z.string(),
      data: z.record(z.string(), z.unknown()),
    }),
  ),
})

type Records = z.infer<typeof Records>['records']

function warn(detail: Record<string, string>) {
  console.warn(
    JSON.stringify({
      event: 'nis_rates_fallback',
      level: 'warn',
      collection: NIS_RATES_COLLECTION,
      ...detail,
    }),
  )
}

/**
 * A number above 0 and, for a share (a `_RATE` or `_SHARE`), at most 1: an
 * editor who types 17.25 for 17.25% gets the in-code rate, not a rate 100
 * times too high.
 */
function isValid(name: keyof NisRates, value: unknown): value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0)
    return false
  return !/_(RATE|SHARE)$/.test(name) || value <= 1
}

/** Each rate from its record's `value`, else from `NIS`. */
export function ratesFromRecords(records: Records): NisRates {
  const values = new Map(records.map((r) => [r.record_key, r.data.value]))
  const rates: { -readonly [K in keyof NisRates]: number } = { ...NIS }
  for (const name of Object.keys(NIS) as Array<keyof NisRates>) {
    const key = recordKey(name)
    const value = values.get(key)
    if (isValid(name, value)) rates[name] = value
    else warn({ record: key, reason: values.has(key) ? 'invalid' : 'missing' })
  }
  return rates
}

/** The rates from api_v2 at `base`, or `NIS` as the top of this file says. */
export async function resolveNisRates(
  base: string | null,
  fetchImpl: typeof fetch = fetch,
  token?: string,
): Promise<NisRates> {
  if (!base) return NIS
  const result = await readPublic(
    base,
    `/collections/${NIS_RATES_COLLECTION}/records`,
    Records,
    fetchImpl,
    token,
  )
  if (result.kind === 'ok') return ratesFromRecords(result.value.records)
  if (result.reason === 'not_found') {
    warn({ reason: 'not_found' })
    return NIS
  }
  throw new Error(
    `api_v2 ${result.reason} for /collections/${NIS_RATES_COLLECTION}`,
  )
}

/** Server function: `resolveNisRates` against the configured api_v2. */
export const getNisRates = createServerFn().handler(() =>
  resolveNisRates(apiV2Base(), fetch, landingToken()),
)
