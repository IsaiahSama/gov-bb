import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MockInstance } from 'vitest'
import { NIS_RATES } from '@api-v2-seed/nis-rates'
import { API_V2_TIMEOUT_MS, apiV2Breaker } from '@/lib/api-v2-reader'
import { estimateBenefits, NIS, suggestedContributions, Tier } from './compute'
import type { EarningsInputs, NisRates } from './compute'
import {
  NIS_RATES_COLLECTION,
  ratesFromRecords,
  recordKey,
  resolveNisRates,
} from './rates'

const BASE = 'https://api-v2.test'

const seasonal: EarningsInputs = {
  goodMonth: 4000,
  slowMonth: 2000,
  goodMonthsPerYear: 8,
}

/** `records` as `GET /collections/nis-rates/records` sends them. */
const body = (records: Array<Record<string, unknown>>) => ({
  collection: {
    key: NIS_RATES_COLLECTION,
    schema: { fields: NIS_RATES.schema.fields },
  },
  records: records.map((data) => ({
    record_key: String(data.key),
    data,
    updated_at: '2026-12-08T00:00:00.000Z',
  })),
})

/** The seed's records, with `changes` (key → value) applied. */
const seedWith = (
  changes: Record<string, unknown> = {},
): Array<Record<string, unknown>> =>
  NIS_RATES.records.map((r) =>
    String(r.key) in changes ? { ...r, value: changes[String(r.key)] } : r,
  )

const json = (status: number, payload: unknown) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

function stubFetch(...responses: Array<Response | Error>) {
  const fn = vi.fn()
  for (const response of responses)
    fn.mockImplementationOnce(async () => {
      if (response instanceof Error) throw response
      return response
    })
  return fn as unknown as typeof fetch & ReturnType<typeof vi.fn>
}

let warn: MockInstance<typeof console.warn>
let error: MockInstance<typeof console.error>

beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  error = vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  apiV2Breaker.reset()
})

/** The `nis_rates_fallback` lines logged, parsed. */
const fallbacks = () =>
  warn.mock.calls
    .map(([line]) => JSON.parse(String(line)) as Record<string, string>)
    .filter((line) => line.event === 'nis_rates_fallback')

/** Every line logged, at either level, parsed. */
const logged = () =>
  [...warn.mock.calls, ...error.mock.calls].map(
    ([line]) => JSON.parse(String(line)) as Record<string, string>,
  )

describe('the api_v2 seed', () => {
  it('holds every in-code rate, with the same value, and nothing else', () => {
    const inCode = Object.fromEntries(
      Object.entries(NIS).map(([name, value]) => [
        recordKey(name as keyof NisRates),
        value,
      ]),
    )
    const seeded = Object.fromEntries(
      NIS_RATES.records.map((r) => [r.key, r.value]),
    )
    expect(seeded).toEqual(inCode)
    expect(NIS_RATES.key).toBe(NIS_RATES_COLLECTION)
  })
})

describe('resolveNisRates', () => {
  it('uses the in-code rates, with no request, when api_v2 is not configured', async () => {
    const fetchImpl = stubFetch()
    expect(await resolveNisRates(null, fetchImpl)).toBe(NIS)
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(fallbacks()).toEqual([])
  })

  it('reads the collection with the landing token, and the seed gives the in-code rates', async () => {
    const fetchImpl = stubFetch(json(200, body(seedWith())))
    expect(await resolveNisRates(BASE, fetchImpl, 'secret')).toEqual(NIS)
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`${BASE}/collections/nis-rates/records`)
    expect(init.headers).toEqual({ 'x-landing-token': 'secret' })
    expect(fallbacks()).toEqual([])
  })

  it('reads at every call, so a rate changed in editor_v2 changes the estimate', async () => {
    const fetchImpl = stubFetch(
      json(200, body(seedWith())),
      json(200, body(seedWith({ 'se-rate': 0.2, 'funeral-grant': 2500 }))),
    )
    const before = await resolveNisRates(BASE, fetchImpl)
    const after = await resolveNisRates(BASE, fetchImpl)

    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(after).toEqual({ ...NIS, SE_RATE: 0.2, FUNERAL_GRANT: 2500 })
    const was = estimateBenefits(seasonal, Tier.Minimum, before)
    const now = estimateBenefits(seasonal, Tier.Minimum, after)
    // 1200 / 0.2 / 12 = 500, down from 579.71 at 17.25%.
    expect(was.monthlyInsurable).toBeCloseTo(579.71, 2)
    expect(now.monthlyInsurable).toBeCloseTo(500, 6)
    expect(now.funeralGrant).toBe(2500)
  })

  it('uses the in-code rates and warns when the collection is not there (404)', async () => {
    const fetchImpl = stubFetch(json(404, { error: 'not found' }))
    expect(await resolveNisRates(BASE, fetchImpl)).toBe(NIS)
    expect(fallbacks()).toEqual([
      expect.objectContaining({
        collection: 'nis-rates',
        level: 'warn',
        reason: 'not_found',
      }),
    ])
  })

  it.each([
    ['a 500', () => json(500, {}), 'status'],
    ['a 401', () => json(401, {}), 'rejected'],
    ['a malformed body', () => json(200, { records: 'none' }), 'malformed'],
    ['a network error', () => new Error('ECONNREFUSED'), 'network'],
  ])(
    'uses the in-code rates on %s, with no error page',
    async (_, response, reason) => {
      expect(await resolveNisRates(BASE, stubFetch(response()))).toBe(NIS)
      // readPublic's line, and no second one from this reader.
      expect(logged()).toEqual([
        expect.objectContaining({ event: 'api_v2_fallback', reason }),
      ])
    },
  )

  it(`uses the in-code rates when api_v2 doesn't answer in ${API_V2_TIMEOUT_MS} ms`, async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const fetchImpl = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise((_resolve, reject) =>
          init?.signal?.addEventListener('abort', () =>
            reject(init.signal?.reason),
          ),
        ),
    )
    const rates = resolveNisRates(BASE, fetchImpl)
    await vi.advanceTimersByTimeAsync(API_V2_TIMEOUT_MS)
    expect(await rates).toBe(NIS)
    expect(logged()).toEqual([
      expect.objectContaining({ event: 'api_v2_fallback', reason: 'timeout' }),
    ])
  })

  it('uses the in-code rates, with no request, while the api_v2 breaker is open', async () => {
    for (let i = 0; i < 3; i++)
      await resolveNisRates(BASE, stubFetch(json(500, {})))
    warn.mockClear()
    error.mockClear()
    const fetchImpl = stubFetch()
    expect(await resolveNisRates(BASE, fetchImpl)).toBe(NIS)
    expect(fetchImpl).not.toHaveBeenCalled()
    // The breaker logged once, when it opened; a refused read logs nothing.
    expect(logged()).toEqual([])
  })
})

describe('ratesFromRecords', () => {
  it('uses the in-code value, and warns, for a record that is missing', () => {
    const records = body(
      seedWith({ 'se-rate': 0.2 }).filter((r) => r.key !== 'pensionable-age'),
    ).records
    expect(ratesFromRecords(records)).toEqual({ ...NIS, SE_RATE: 0.2 })
    expect(fallbacks()).toEqual([
      expect.objectContaining({ record: 'pensionable-age', reason: 'missing' }),
    ])
  })

  it.each([
    ['text', '0.2'],
    ['zero', 0],
    ['below zero', -1],
    ['absent', undefined],
  ])(
    'uses the in-code value, and warns, for a value that is %s',
    (_, value) => {
      const records = body(seedWith({ 'max-monthly-insurable': value })).records
      expect(ratesFromRecords(records)).toEqual(NIS)
      expect(fallbacks()).toEqual([
        expect.objectContaining({
          record: 'max-monthly-insurable',
          reason: 'invalid',
        }),
      ])
    },
  )

  it.each(['se-rate', 'moderate-share'])(
    'uses the in-code value, and warns, for a %s above 1 (a percentage typed as a share)',
    (key) => {
      const records = body(seedWith({ [key]: 17.25 })).records
      expect(ratesFromRecords(records)).toEqual(NIS)
      expect(fallbacks()).toEqual([
        expect.objectContaining({ record: key, reason: 'invalid' }),
      ])
    },
  )

  it('takes a share of exactly 1, and an amount above 1', () => {
    const records = body(
      seedWith({ 'sickness-rate': 1, 'pensionable-age': 70 }),
    ).records
    expect(ratesFromRecords(records)).toEqual({
      ...NIS,
      SICKNESS_RATE: 1,
      PENSIONABLE_AGE: 70,
    })
    expect(fallbacks()).toEqual([])
  })

  it('lets each tier amount change the amounts to compare', () => {
    const rates = ratesFromRecords(
      body(
        seedWith({
          'min-annual-contribution': 2400,
          'moderate-share': 0.2,
          'stronger-floor': 800,
        }),
      ).records,
    )
    // monthlyAvg ≈ 3333.33: minimum 2400 / 12, moderate 20% ≈ 670, stronger
    // 15% (500) below its new floor of 800.
    expect(suggestedContributions(seasonal, rates)).toEqual({
      minimum: 200,
      moderate: 670,
      stronger: 800,
    })
  })
})
