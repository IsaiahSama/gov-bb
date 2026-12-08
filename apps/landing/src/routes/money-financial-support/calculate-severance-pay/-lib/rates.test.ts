import { SEVERANCE_RATES } from '@api-v2-seed/severance-rates'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { API_V2_TIMEOUT_MS, apiV2Breaker } from '@/lib/api-v2-reader'
import {
  calculateSeverance,
  DEFAULT_SEVERANCE_RATES,
  Employment,
  PayPeriod,
  Reason,
} from './compute'
import { rateRecords, resolveSeveranceRates } from './rates'

const BASE = 'http://api.example'

type Data = Record<string, string | number>

/** The seed's records, as data. */
const SEED = SEVERANCE_RATES.records as Data[]

/** A record an editor added. */
const rate = (key: string, value: number) => ({ key, label: key, value })

/** `GET /collections/severance-rates/records` holding `data`. */
const records = (data: Data[]) =>
  new Response(
    JSON.stringify({
      collection: { key: 'severance-rates', schema: SEVERANCE_RATES.schema },
      records: data.map((row) => ({ record_key: row.key, data: row })),
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  )

/** The seed with `changes` applied: a value by record key, or undefined to delete it. */
const edited = (changes: Record<string, unknown>) =>
  SEED.filter(
    (row) => !(row.key in changes) || changes[row.key] !== undefined,
  ).map((row) =>
    row.key in changes ? { ...row, value: changes[row.key] } : row,
  ) as Data[]

function stubFetch(...responses: Array<Response | Error>) {
  const fn = vi.fn()
  for (const response of responses)
    fn.mockImplementationOnce(async () => {
      if (response instanceof Error) throw response
      return response
    })
  return fn as unknown as typeof fetch & ReturnType<typeof vi.fn>
}

let warn: ReturnType<typeof vi.spyOn>
let error: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  apiV2Breaker.reset()
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  error = vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** The warning lines, parsed. */
const warnings = () =>
  warn.mock.calls.map(
    ([line]: unknown[]) => JSON.parse(String(line)) as unknown,
  )

/** Every line logged, at either level, parsed. */
const logged = () =>
  [...warn.mock.calls, ...error.mock.calls].map(
    ([line]: unknown[]) => JSON.parse(String(line)) as unknown,
  )

describe('severance-rates seed', () => {
  it('holds the in-code rates, so the two cannot drift', () => {
    expect(
      Object.fromEntries(SEED.map(({ key, value }) => [key, value])),
    ).toEqual(rateRecords(DEFAULT_SEVERANCE_RATES))
  })
})

describe('resolveSeveranceRates', () => {
  it('uses the in-code rates, with no request, when api_v2 is unset', async () => {
    const fetchImpl = stubFetch()
    await expect(resolveSeveranceRates(null, fetchImpl)).resolves.toBe(
      DEFAULT_SEVERANCE_RATES,
    )
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
  })

  it('reads the collection with the landing token', async () => {
    const fetchImpl = stubFetch(records(SEED))
    await expect(
      resolveSeveranceRates(BASE, fetchImpl, 'landing-secret'),
    ).resolves.toEqual(DEFAULT_SEVERANCE_RATES)
    expect(fetchImpl).toHaveBeenCalledWith(
      `${BASE}/collections/severance-rates/records`,
      expect.objectContaining({
        headers: { 'x-landing-token': 'landing-secret' },
      }),
    )
    expect(warn).not.toHaveBeenCalled()
  })

  it('uses an edited rate on the next read, with no deploy', async () => {
    const fetchImpl = stubFetch(
      records(SEED),
      records(
        edited({
          'tier-1-weeks-per-year': 3,
          'insurable-ceiling-2025-weekly': 1300,
        }),
      ),
    )
    const input = {
      employment: Employment.No,
      reason: Reason.Redundancy,
      startIso: '2015-01-01',
      endIso: '2025-01-01',
      period: PayPeriod.Weekly,
      simpleAvg: 5000,
    }

    const before = await resolveSeveranceRates(BASE, fetchImpl)
    expect(calculateSeverance(input, before)).toMatchObject({
      avgWeekly: 1219,
      severance: 1219 * 2.5 * 10,
    })

    const after = await resolveSeveranceRates(BASE, fetchImpl)
    expect(after.weeksPerYear.tier1).toBe(3)
    expect(after.insurableCeilings[2025]).toEqual({
      weekly: 1300,
      monthly: 5280,
    })
    expect(calculateSeverance(input, after)).toMatchObject({
      avgWeekly: 1300,
      severance: 1300 * 3 * 10,
      ceilingApplied: { weekly: 1300, monthly: 5280 },
    })
  })

  it('uses the in-code rates, and warns, when the collection is not there', async () => {
    const fetchImpl = stubFetch(new Response(null, { status: 404 }))
    await expect(resolveSeveranceRates(BASE, fetchImpl)).resolves.toBe(
      DEFAULT_SEVERANCE_RATES,
    )
    expect(warnings()).toEqual([
      {
        event: 'api_v2_collection_fallback',
        level: 'warn',
        collection: 'severance-rates',
        reason: 'not_found',
      },
    ])
  })

  it('uses the in-code value, and warns, for a record that is missing or not a positive number', async () => {
    const fetchImpl = stubFetch(
      records(
        edited({
          'max-years-counted': undefined,
          'tier-1-last-year': '10',
          'tier-2-last-year': 0,
          'tier-3-weeks-per-year': -3.5,
          'insurable-ceiling-2026-monthly': true,
          'tier-2-weeks-per-year': 4,
        }),
      ),
    )
    const rates = await resolveSeveranceRates(BASE, fetchImpl)
    expect(rates).toEqual({
      ...DEFAULT_SEVERANCE_RATES,
      weeksPerYear: { ...DEFAULT_SEVERANCE_RATES.weeksPerYear, tier2: 4 },
    })
    expect(warnings()).toEqual([
      {
        event: 'api_v2_collection_fallback',
        level: 'warn',
        collection: 'severance-rates',
        reason: 'invalid_record',
        records: [
          'max-years-counted',
          'tier-1-last-year',
          'tier-2-last-year',
          'tier-3-weeks-per-year',
          'insurable-ceiling-2026-monthly',
        ],
      },
    ])
  })

  it('ignores a record it has no rate for', async () => {
    const fetchImpl = stubFetch(
      records([...SEED, { key: 'something-else', label: 'Other', value: 9 }]),
    )
    await expect(resolveSeveranceRates(BASE, fetchImpl)).resolves.toEqual(
      DEFAULT_SEVERANCE_RATES,
    )
    expect(warn).not.toHaveBeenCalled()
  })

  it("uses a year's ceiling an editor added", async () => {
    const fetchImpl = stubFetch(
      records([
        ...SEED,
        rate('insurable-ceiling-2027-weekly', 1257),
        rate('insurable-ceiling-2027-monthly', 5440),
      ]),
    )
    const rates = await resolveSeveranceRates(BASE, fetchImpl)
    expect(rates.insurableCeilings).toEqual({
      ...DEFAULT_SEVERANCE_RATES.insurableCeilings,
      2027: { weekly: 1257, monthly: 5440 },
    })
    expect(warn).not.toHaveBeenCalled()
  })

  it("leaves out, and warns about, an added year's ceiling with one record", async () => {
    const fetchImpl = stubFetch(
      records([...SEED, rate('insurable-ceiling-2027-weekly', 1257)]),
    )
    const rates = await resolveSeveranceRates(BASE, fetchImpl)
    expect(rates.insurableCeilings).toEqual(
      DEFAULT_SEVERANCE_RATES.insurableCeilings,
    )
    expect(warnings()).toMatchObject([
      {
        reason: 'invalid_record',
        records: ['insurable-ceiling-2027-monthly'],
      },
    ])
  })

  it.each([
    ['tier 1 past tier 2', { 'tier-1-last-year': 25 }],
    ['tier 2 past the most years', { 'tier-2-last-year': 40 }],
    ['a part year', { 'tier-1-last-year': 10.5 }],
  ])('uses the in-code year rates, and warns, for %s', async (_, changes) => {
    const fetchImpl = stubFetch(
      records(edited({ ...changes, 'tier-2-weeks-per-year': 4 })),
    )
    const rates = await resolveSeveranceRates(BASE, fetchImpl)
    expect(rates).toEqual({
      ...DEFAULT_SEVERANCE_RATES,
      weeksPerYear: { ...DEFAULT_SEVERANCE_RATES.weeksPerYear, tier2: 4 },
    })
    expect(warnings()).toEqual([
      {
        event: 'api_v2_collection_fallback',
        level: 'warn',
        collection: 'severance-rates',
        reason: 'inconsistent_years',
        records: ['max-years-counted', 'tier-1-last-year', 'tier-2-last-year'],
      },
    ])
  })

  it('uses the in-code rates, with no request, while the api_v2 breaker is open', async () => {
    for (let i = 0; i < 3; i++)
      await resolveSeveranceRates(
        BASE,
        stubFetch(new Response('down', { status: 500 })),
      )
    warn.mockClear()
    error.mockClear()
    const fetchImpl = stubFetch()
    await expect(resolveSeveranceRates(BASE, fetchImpl)).resolves.toBe(
      DEFAULT_SEVERANCE_RATES,
    )
    expect(fetchImpl).not.toHaveBeenCalled()
    // The breaker logged once, when it opened; a refused read logs nothing.
    expect(logged()).toEqual([])
  })

  it.each([
    ['a 500', () => new Response('down', { status: 500 }), 'status'],
    ['a 401', () => new Response(null, { status: 401 }), 'rejected'],
    [
      'a malformed body',
      () => new Response('{"nope":1}', { status: 200 }),
      'malformed',
    ],
    ['a network error', () => new TypeError('fetch failed'), 'network'],
  ])(
    'uses the in-code rates on %s, with no error page',
    async (_, response, reason) => {
      await expect(
        resolveSeveranceRates(BASE, stubFetch(response())),
      ).resolves.toBe(DEFAULT_SEVERANCE_RATES)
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
    const rates = resolveSeveranceRates(BASE, fetchImpl)
    await vi.advanceTimersByTimeAsync(API_V2_TIMEOUT_MS)
    await expect(rates).resolves.toBe(DEFAULT_SEVERANCE_RATES)
    expect(logged()).toEqual([
      expect.objectContaining({ event: 'api_v2_fallback', reason: 'timeout' }),
    ])
  })
})
