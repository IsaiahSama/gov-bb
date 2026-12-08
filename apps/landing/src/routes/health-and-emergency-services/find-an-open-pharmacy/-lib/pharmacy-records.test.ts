import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apiV2Breaker } from '@/lib/api-v2-reader'
import { PHARMACIES, PHARMACIES_LAST_UPDATED } from '../-data/pharmacies'
import type { Pharmacy } from '../-data/pharmacies'
import {
  parseRanges,
  pharmacyFromRecord,
  pharmacyList,
  resolvePharmacies,
} from './pharmacy-records'

const BASE = 'http://api.example'

/** api_v2's seed records, which `import-collections` loads (#3206). */
const SEED: Array<Record<string, string | number | Array<string>>> = JSON.parse(
  readFileSync(
    new URL(
      '../../../../../../api_v2/src/seed-data/pharmacies.json',
      import.meta.url,
    ),
    'utf8',
  ),
)

/** The seed records as `GET /collections/pharmacies/records` sends them. */
const body = (records = SEED, updated_at = '2026-12-08T15:00:00.000Z') => ({
  collection: {
    key: 'pharmacies',
    title: 'Pharmacies',
    record_key: 'slug',
    schema: { fields: [{ key: 'slug', label: 'Slug' }] },
  },
  records: records.map((data) => ({
    record_key: String(data.slug),
    data,
    updated_at,
  })),
})

/** The in-code list as the collection holds it: without `verification`. */
const IN_CODE = PHARMACIES.map(
  ({ verification: _, ...pharmacy }): Pharmacy => pharmacy,
)

const json = (status: number, payload: unknown) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

function stubFetch(response: Response | Error) {
  return vi.fn(async () => {
    if (response instanceof Error) throw response
    return response
  }) as unknown as typeof fetch & ReturnType<typeof vi.fn>
}

const CS = {
  slug: 'c-s-pharmacy',
  name: 'C S Pharmacy',
  type: 'private',
  'ppp-status': 'participating',
  parish: 'St. Michael',
  address: 'Bay Street, St. Michael',
}

afterEach(() => {
  vi.restoreAllMocks()
  apiV2Breaker.reset()
})

describe('the api_v2 seed records', () => {
  it('read back as exactly the in-code pharmacies, hours included', () => {
    const warn = vi.spyOn(console, 'warn')
    const { pharmacies } = pharmacyList(body().records)
    expect(pharmacies).toHaveLength(163)
    expect(pharmacies).toEqual(IN_CODE)
    expect(warn).not.toHaveBeenCalled()
  })
})

describe('parseRanges', () => {
  it.each([
    ['Closed', []],
    [' closed ', []],
    ['08:15-22:00', [{ opens: '08:15', closes: '22:00' }]],
    [
      '08:00-15:00, 18:45-21:00',
      [
        { opens: '08:00', closes: '15:00' },
        { opens: '18:45', closes: '21:00' },
      ],
    ],
    ['00:00 – 24:00', [{ opens: '00:00', closes: '24:00' }]],
  ])('reads %j', (value, ranges) => {
    expect(parseRanges(value)).toEqual(ranges)
  })

  it.each([
    '8-5',
    '8:00-17:00',
    '09:00-08:00',
    '09:00-09:00',
    '24:00-24:00',
    '08:00-12:00, 11:00-15:00',
    '13:00-15:00, 08:00-12:00',
    '08:00-12:00, Closed',
    '08:00-12:00-15:00',
    'Open',
  ])('is null for %j', (value) => {
    expect(parseRanges(value)).toBeNull()
  })
})

describe('pharmacyFromRecord', () => {
  const week = {
    'hours-mon': '08:00-17:00',
    'hours-tue': '08:00-17:00',
    'hours-wed': '08:00-17:00',
    'hours-thu': '08:00-17:00',
    'hours-fri': '08:00-18:00',
    'hours-sat': '08:00-16:30',
    'hours-sun': 'Closed',
  }

  it('gives no hours, phone or place when the record has none', () => {
    expect(pharmacyFromRecord(CS.slug, CS)).toEqual({
      slug: 'c-s-pharmacy',
      name: 'C S Pharmacy',
      type: 'private',
      pppStatus: 'participating',
      parish: 'St. Michael',
      address: 'Bay Street, St. Michael',
      phone: '',
    })
  })

  it('reads the week, holiday hours, place and numbers', () => {
    expect(
      pharmacyFromRecord(CS.slug, {
        ...CS,
        ...week,
        'bank-holiday-hours': 'Closed',
        phone: '(246) 555-0100',
        'additional-phones': ['(246) 555-0101'],
        lat: 13.1,
        lon: -59.6,
      }),
    ).toMatchObject({
      phone: '(246) 555-0100',
      additionalPhones: ['(246) 555-0101'],
      hours: {
        fri: [{ opens: '08:00', closes: '18:00' }],
        sun: [],
      },
      bankHolidayHours: [],
      coords: { lat: 13.1, lon: -59.6 },
    })
  })

  it('leaves out, with a warning, a week with a day missing or unreadable', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { 'hours-sun': _, ...sixDays } = week
    for (const data of [
      { ...CS, ...sixDays },
      { ...CS, ...week, 'hours-mon': '8 to 5' },
      { ...CS, ...week, 'hours-tue': 9 },
    ])
      expect(pharmacyFromRecord(CS.slug, data)).not.toHaveProperty('hours')
    expect(warn).toHaveBeenCalledTimes(3)
    expect(JSON.parse(String(warn.mock.calls[0]?.[0]))).toMatchObject({
      event: 'pharmacy_record_invalid',
      record: 'c-s-pharmacy',
    })
  })

  it('leaves out unreadable holiday hours and a half-set place', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const pharmacy = pharmacyFromRecord(CS.slug, {
      ...CS,
      'bank-holiday-hours': 'varies',
      lat: 13.1,
    })
    expect(pharmacy).not.toHaveProperty('bankHolidayHours')
    expect(pharmacy).not.toHaveProperty('coords')
  })

  it('reads type, participation and parish whatever their case or full stops', () => {
    expect(
      pharmacyFromRecord(CS.slug, {
        ...CS,
        type: 'Private',
        'ppp-status': 'PARTICIPATING',
        parish: 'st michael',
      }),
    ).toMatchObject({
      type: 'private',
      pppStatus: 'participating',
      parish: 'St. Michael',
    })
  })

  it.each([
    { name: undefined },
    { address: ' ' },
    { type: 'clinic' },
    { 'ppp-status': 'yes' },
    { parish: 'St. Elsewhere' },
  ])('is null, with a warning, for %j', (change) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const data: Record<string, string> = { ...CS }
    for (const [key, value] of Object.entries(change))
      if (value === undefined) delete data[key]
      else data[key] = value
    expect(pharmacyFromRecord(CS.slug, data)).toBeNull()
    expect(warn).toHaveBeenCalledOnce()
  })
})

describe('pharmacyList', () => {
  it('is dated the Barbados day the newest record changed on', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const records = [
      { record_key: CS.slug, data: CS, updated_at: '2026-11-02T12:00:00Z' },
      // 1 December 2026, 02:00 UTC is still 30 November in Barbados.
      { record_key: 'b', data: CS, updated_at: '2026-12-01T02:00:00.000Z' },
      { record_key: 'c', data: CS, updated_at: 'not a date' },
      // A record the finder can't show doesn't date the list.
      {
        record_key: 'd',
        data: { ...CS, type: 'clinic' },
        updated_at: '2026-12-05T12:00:00.000Z',
      },
    ]
    expect(pharmacyList(records).lastUpdated).toBe('2026-11-30')
  })

  it('keeps the in-code date when no record is dated', () => {
    expect(pharmacyList([{ record_key: CS.slug, data: CS }]).lastUpdated).toBe(
      PHARMACIES_LAST_UPDATED,
    )
  })
})

describe('resolvePharmacies', () => {
  it('uses the in-code list, with no request, when api_v2 isn’t configured', async () => {
    const fetchImpl = stubFetch(json(200, body()))
    expect(await resolvePharmacies(null, fetchImpl)).toEqual({
      pharmacies: PHARMACIES,
      lastUpdated: PHARMACIES_LAST_UPDATED,
    })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('reads the pharmacies collection on every call, with landing’s token', async () => {
    const edited = SEED.map((data) =>
      data.slug === 'c-s-pharmacy' ? { ...data, 'hours-sat': 'Closed' } : data,
    )
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(json(200, body()))
      .mockResolvedValueOnce(json(200, body(edited)))
    const first = await resolvePharmacies(BASE, fetchImpl, 'secret')
    expect(first).toEqual({ pharmacies: IN_CODE, lastUpdated: '2026-12-08' })
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`${BASE}/collections/pharmacies/records`)
    expect(init.headers).toEqual({ 'x-landing-token': 'secret' })

    // An edit in editor_v2 shows on the next read: nothing is kept.
    const second = await resolvePharmacies(BASE, fetchImpl, 'secret')
    expect(
      second.pharmacies.find((p) => p.slug === 'c-s-pharmacy')?.hours?.sat,
    ).toEqual([])
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('uses the in-code list, with a warning, when the collection is missing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(
      await resolvePharmacies(BASE, stubFetch(json(404, { error: 'none' }))),
    ).toEqual({ pharmacies: PHARMACIES, lastUpdated: PHARMACIES_LAST_UPDATED })
    expect(JSON.parse(String(warn.mock.calls[0]?.[0]))).toEqual({
      event: 'api_v2_collection_missing',
      level: 'warn',
      url: '/collections/pharmacies/records',
    })
  })

  // ADR 0140: until the cutover, a failed read shows the in-code list and
  // no error. readPublic logs the failure; no second line is added.
  it.each([
    ['a 5xx', () => json(503, {})],
    ['a refused request', () => json(403, {})],
    ['a malformed body', () => json(200, { records: 'none' })],
    ['a network failure', () => new TypeError('fetch failed')],
  ])('uses the in-code list on %s', async (_, response) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await resolvePharmacies(BASE, stubFetch(response()))).toEqual({
      pharmacies: PHARMACIES,
      lastUpdated: PHARMACIES_LAST_UPDATED,
    })
    for (const [line] of warn.mock.calls)
      expect(String(line)).not.toContain('api_v2_collection_missing')
  })

  it('uses the in-code list, with no request, while the breaker is open', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const failing = stubFetch(json(503, {}))
    for (let i = 0; i < 3; i++) await resolvePharmacies(BASE, failing)
    const fetchImpl = stubFetch(json(200, body()))
    expect(await resolvePharmacies(BASE, fetchImpl)).toEqual({
      pharmacies: PHARMACIES,
      lastUpdated: PHARMACIES_LAST_UPDATED,
    })
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})
