import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MockInstance } from 'vitest'
import type { RecordValue } from '@/lib/api-v2-collections'
import { apiV2Breaker } from '@/lib/api-v2-reader'
import { calculatePension, DEFAULT_PENSION_RATES } from './compute'
import type { PensionRates } from './compute'
import { pensionRates, RATE_KEYS, resolvePensionRates } from './rates'

const BASE = 'http://api.example'

/** The collection as api_v2 sends it, holding `values` by record key. */
const collection = (values: Record<string, RecordValue | undefined>) => ({
  collection: {
    key: 'pension-rates',
    schema: {
      fields: [
        { key: 'key', label: 'Key' },
        { key: 'label', label: 'Label' },
        { key: 'value', label: 'Value' },
      ],
    },
  },
  records: Object.entries(values).map(([key, value]) => ({
    record_key: key,
    data: { key, label: key, ...(value !== undefined && { value }) },
  })),
})

/** The in-code rates, by record key. */
const DEFAULT_RECORDS = Object.fromEntries(
  Object.entries(RATE_KEYS).map(([rate, key]) => [
    key,
    DEFAULT_PENSION_RATES[rate as keyof PensionRates],
  ]),
)

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

function stubFetch(...responses: Array<Response | Error>) {
  const fetchImpl = vi.fn()
  for (const response of responses)
    fetchImpl.mockImplementationOnce(async () => {
      if (response instanceof Error) throw response
      return response
    })
  return fetchImpl as unknown as typeof fetch & ReturnType<typeof vi.fn>
}

/** The `pension_rates_fallback` lines logged, parsed. */
const warnings = (spy: MockInstance<typeof console.warn>) =>
  spy.mock.calls
    .map(([line]) => JSON.parse(String(line)) as Record<string, unknown>)
    .filter((line) => line.event === 'pension_rates_fallback')

let warn: MockInstance<typeof console.warn>
beforeEach(() => {
  apiV2Breaker.reset()
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => vi.restoreAllMocks())

describe('the pension-rates seed collection', () => {
  it('holds exactly the in-code rates, so the two cannot drift', async () => {
    // api_v2's seed file, by path: landing doesn't depend on api_v2.
    const seed = fileURLToPath(
      new URL(
        '../../../../../../api_v2/src/seed-data/pension-rates.ts',
        import.meta.url,
      ),
    )
    const { PENSION_RATES } = (await import(/* @vite-ignore */ seed)) as {
      PENSION_RATES: {
        key: string
        records: Array<{ key: string; value: number }>
      }
    }
    expect(PENSION_RATES.key).toBe('pension-rates')
    expect(
      Object.fromEntries(PENSION_RATES.records.map((r) => [r.key, r.value])),
    ).toEqual(DEFAULT_RECORDS)
  })
})

describe('pensionRates', () => {
  it('reads every rate from its record', () => {
    const rates = pensionRates(
      collection({
        'max-pensionable-months': 480,
        'service-warning-months': 60,
        'reduced-pension-fraction': 0.8,
        'gratuity-multiplier': 10,
      }).records,
    )
    expect(rates).toEqual({
      maxPensionableMonths: 480,
      serviceWarningMonths: 60,
      reducedPensionFraction: 0.8,
      gratuityMultiplier: 10,
    })
    expect(warnings(warn)).toEqual([])
  })

  it('uses the in-code value, with a warning, for a missing record', () => {
    const { 'gratuity-multiplier': _, ...rest } = DEFAULT_RECORDS
    const rates = pensionRates(
      collection({ ...rest, 'max-pensionable-months': 480 }).records,
    )
    expect(rates).toEqual({
      ...DEFAULT_PENSION_RATES,
      maxPensionableMonths: 480,
    })
    expect(warnings(warn)).toEqual([
      {
        event: 'pension_rates_fallback',
        level: 'warn',
        reason: 'missing',
        record: 'gratuity-multiplier',
      },
    ])
  })

  it.each([
    ['text', 'six hundred'],
    ['no value', undefined],
    ['zero', 0],
    ['negative', -1],
    ['a list', ['600']],
    ['true', true],
    ['a part month', 600.5],
  ])('uses the in-code value, with a warning, for %s', (_, value) => {
    const rates = pensionRates(
      collection({ ...DEFAULT_RECORDS, 'max-pensionable-months': value })
        .records,
    )
    expect(rates).toEqual(DEFAULT_PENSION_RATES)
    expect(warnings(warn)).toEqual([
      expect.objectContaining({
        reason: 'invalid',
        record: 'max-pensionable-months',
      }),
    ])
  })

  it('refuses a reduced pension share above 1', () => {
    const rates = pensionRates(
      collection({ ...DEFAULT_RECORDS, 'reduced-pension-fraction': 75 })
        .records,
    )
    expect(rates.reducedPensionFraction).toBe(0.75)
    expect(warnings(warn)).toEqual([
      expect.objectContaining({ record: 'reduced-pension-fraction' }),
    ])
  })
})

describe('resolvePensionRates', () => {
  it('uses the in-code rates, without a request or a warning, when api_v2 is unset', async () => {
    const fetchImpl = stubFetch()
    expect(await resolvePensionRates(null, fetchImpl)).toBe(
      DEFAULT_PENSION_RATES,
    )
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(warnings(warn)).toEqual([])
  })

  it('reads the collection, sending the landing token', async () => {
    const fetchImpl = stubFetch(
      json(200, collection({ ...DEFAULT_RECORDS, 'gratuity-multiplier': 10 })),
    )
    const rates = await resolvePensionRates(BASE, fetchImpl, 'landing-secret')
    expect(rates).toEqual({ ...DEFAULT_PENSION_RATES, gratuityMultiplier: 10 })
    const [url, init] = fetchImpl.mock.calls[0]
    expect(url).toBe(`${BASE}/collections/pension-rates/records`)
    expect(init.headers).toEqual({ 'x-landing-token': 'landing-secret' })
  })

  it('reads again on every call, so an edited rate changes the result with no deploy', async () => {
    const fetchImpl = stubFetch(
      json(200, collection(DEFAULT_RECORDS)),
      json(
        200,
        collection({ ...DEFAULT_RECORDS, 'max-pensionable-months': 480 }),
      ),
    )
    const input = {
      startMonth: 1,
      startYear: 2000,
      endMonth: 1,
      endYear: 2020,
      nopayMonths: 0,
      salary: 60_000,
    }
    const before = calculatePension(
      input,
      await resolvePensionRates(BASE, fetchImpl),
    )
    const after = calculatePension(
      input,
      await resolvePensionRates(BASE, fetchImpl),
    )
    expect(before.fullAnnual).toBe(24_000)
    expect(after.fullAnnual).toBe(30_000)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  // ADR 0140: until the cutover a failed read uses the in-code data, and the
  // citizen sees no error.
  it.each([
    ['the collection is not there (404)', () => json(404, {})],
    ['a 500', () => json(500, {})],
    ['a malformed body', () => json(200, { records: 'nope' })],
    ['a network error', () => new TypeError('fetch failed')],
    ['a refused request', () => json(403, {})],
  ])('uses the in-code rates, with a warning, on %s', async (_, response) => {
    expect(await resolvePensionRates(BASE, stubFetch(response()))).toBe(
      DEFAULT_PENSION_RATES,
    )
    expect(warnings(warn)).toEqual([
      {
        event: 'pension_rates_fallback',
        level: 'warn',
        reason: 'unavailable',
        collection: 'pension-rates',
      },
    ])
  })

  it('uses the in-code rates, with no request, while the breaker is open', async () => {
    for (let i = 0; i < 3; i++)
      await resolvePensionRates(BASE, stubFetch(json(500, {})))
    const fetchImpl = stubFetch()
    expect(await resolvePensionRates(BASE, fetchImpl)).toBe(
      DEFAULT_PENSION_RATES,
    )
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})
