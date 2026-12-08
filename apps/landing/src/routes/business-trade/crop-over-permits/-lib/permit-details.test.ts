import { CROP_OVER_PERMITS } from '@api-v2-seed/crop-over-permits'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MockInstance } from 'vitest'
import { apiV2Breaker } from '@/lib/api-v2-reader'
import { EMPTY_FEATURES, getActivePermits } from './compute'
import type { Features } from './compute'
import { permitsFromRecords, resolveCropOverPermits } from './permit-details'
import { PERMITS } from './permits'
import type { VenueFlag } from './permits'

const BASE = 'http://api.example'
const URL = `${BASE}/collections/crop-over-permits/records`

/** The seed's records, as api_v2 sends them. */
const seedRecords = () =>
  CROP_OVER_PERMITS.records.map((data) => ({
    record_key: String(data.key),
    data: { ...data },
    updated_at: '2026-12-08T00:00:00.000Z',
  }))

type Row = ReturnType<typeof seedRecords>[number]

const body = (records: Array<Row>) => ({
  collection: {
    key: CROP_OVER_PERMITS.key,
    title: CROP_OVER_PERMITS.title,
    record_key: CROP_OVER_PERMITS.record_key,
    schema: CROP_OVER_PERMITS.schema,
    schema_version: 1,
    updated_at: '2026-12-08T00:00:00.000Z',
  },
  records,
})

const json = (status: number, value: unknown) =>
  new Response(JSON.stringify(value), {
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

/** The seed's records with one record's data changed. */
const editing = (key: string, change: Record<string, unknown>) =>
  seedRecords().map((row) =>
    row.record_key === key
      ? { ...row, data: { ...row.data, ...change } as Row['data'] }
      : row,
  )

const byId = (permits: ReturnType<typeof permitsFromRecords>, id: string) =>
  permits.find((p) => p.id === id)!

let warn: MockInstance<typeof console.warn>
const warned = () =>
  warn.mock.calls.map(([line]) => JSON.parse(String(line)) as unknown)

beforeEach(() => {
  apiV2Breaker.reset()
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => vi.restoreAllMocks())

describe('the crop-over-permits seed', () => {
  it('equals the in-code permits, so the two cannot drift', () => {
    expect(permitsFromRecords(seedRecords())).toEqual(PERMITS)
    expect(warn).not.toHaveBeenCalled()
  })

  it('has one record per in-code permit, keyed by its id', () => {
    expect(seedRecords().map((r) => r.record_key)).toEqual(
      PERMITS.map((p) => p.id),
    )
  })

  it('recommends the same permits as the in-code data for every answer', () => {
    const permits = permitsFromRecords(seedRecords())
    const venues: Array<VenueFlag | null> = [
      null,
      'private',
      'beach',
      'road',
      'water',
    ]
    const keys = Object.keys(EMPTY_FEATURES) as Array<keyof Features>
    for (let mask = 0; mask < 1 << keys.length; mask++) {
      const features = Object.fromEntries(
        keys.map((key, i) => [key, (mask & (1 << i)) !== 0]),
      ) as unknown as Features
      for (const venue of venues)
        expect(getActivePermits(venue, features, permits)).toEqual(
          getActivePermits(venue, features),
        )
    }
  })
})

describe('permitsFromRecords', () => {
  it('shows a record’s edited details, keeping the in-code conditions and step', () => {
    const permits = permitsFromRecords(
      editing('venue', {
        name: 'Beach and park permit',
        lead: '4 weeks',
        documents: ['One form', 'Another form'],
      }),
    )
    const venue = byId(permits, 'venue')
    expect(venue).toMatchObject({
      name: 'Beach and park permit',
      lead: '4 weeks',
      docs: ['One form', 'Another form'],
      step: 1,
      conditions: ['beach'],
    })
    expect(
      getActivePermits('beach', EMPTY_FEATURES, permits).map((p) => p.name),
    ).toContain('Beach and park permit')
  })

  it('leaves out an optional detail an editor cleared', () => {
    const rows = seedRecords().map((row) => {
      if (row.record_key !== 'venue') return row
      const {
        website: _w,
        phone: _p,
        'has-fees': _f,
        documents: _d,
        ...data
      } = row.data
      return { ...row, data }
    })
    const venue = byId(permitsFromRecords(rows), 'venue')
    expect(venue.link).toBeUndefined()
    expect(venue.applyInPerson).toEqual({
      address: 'NCC, Codrington House, Haggatt Hall, St. Michael',
      email: 'specialprojectsoffice@ncc.gov.bb',
    })
    // A boolean an editor unticks is absent, not false.
    expect(venue.hasFees).toBe(false)
    expect(venue.docs).toEqual([])
    expect(warn).not.toHaveBeenCalled()
  })

  it('drops a link that isn’t http(s)', () => {
    const permits = permitsFromRecords(
      editing('liquor-licence', { 'apply-online': 'javascript:alert(1)' }),
    )
    expect(byId(permits, 'liquor-licence').applyOnline).toBeUndefined()
  })

  it('shows a deleted permit’s in-code details, with a warning, so the tool still lists it', () => {
    const rows = seedRecords().filter((r) => r.record_key !== 'venue')
    const permits = permitsFromRecords(rows)
    expect(byId(permits, 'venue')).toEqual(byId(PERMITS, 'venue'))
    expect(
      getActivePermits('beach', EMPTY_FEATURES, permits).map((p) => p.id),
    ).toEqual(getActivePermits('beach', EMPTY_FEATURES).map((p) => p.id))
    expect(warned()).toEqual([
      {
        event: 'api_v2_collection_fallback',
        level: 'warn',
        collection: 'crop-over-permits',
        reason: 'missing_record',
        records: ['venue'],
      },
    ])
  })

  it.each([
    ['no name', { name: undefined }],
    ['an unknown urgency', { urgency: 'red' }],
    ['a lead time that isn’t text', { lead: 3 }],
  ])(
    'shows the in-code details, with a warning, for a record with %s',
    (_, change) => {
      const permits = permitsFromRecords(editing('fire-safety', change))
      expect(byId(permits, 'fire-safety')).toEqual(byId(PERMITS, 'fire-safety'))
      expect(warned()).toEqual([
        expect.objectContaining({
          reason: 'invalid_record',
          records: ['fire-safety'],
        }),
      ])
    },
  )

  it('ignores a record with no in-code permit', () => {
    const extra = { ...seedRecords()[0], record_key: 'new-permit' }
    expect(permitsFromRecords([...seedRecords(), extra])).toEqual(PERMITS)
  })
})

describe('resolveCropOverPermits', () => {
  it('uses the in-code permits, with no request, when api_v2 isn’t configured', async () => {
    const fetchImpl = stubFetch()
    expect(await resolveCropOverPermits(null, fetchImpl)).toBe(PERMITS)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('reads the collection with landing’s token on every call, so an edit shows with no deploy', async () => {
    const fetchImpl = stubFetch(
      json(200, body(seedRecords())),
      json(200, body(editing('loud-music', { lead: '8 weeks' }))),
    )
    const first = await resolveCropOverPermits(BASE, fetchImpl, 'secret')
    expect(byId(first, 'loud-music').lead).toBe('6 weeks')
    const second = await resolveCropOverPermits(BASE, fetchImpl, 'secret')
    expect(byId(second, 'loud-music').lead).toBe('8 weeks')

    expect(fetchImpl).toHaveBeenCalledTimes(2)
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(URL)
    expect(init.headers).toEqual({ 'x-landing-token': 'secret' })
  })

  it('uses the in-code permits, with a warning, when the collection isn’t imported yet', async () => {
    const fetchImpl = stubFetch(json(404, { error: 'not_found' }))
    expect(await resolveCropOverPermits(BASE, fetchImpl)).toBe(PERMITS)
    expect(warned()).toEqual([
      {
        event: 'api_v2_collection_fallback',
        level: 'warn',
        collection: 'crop-over-permits',
        reason: 'not_found',
      },
    ])
  })

  // ADR 0140: until the cutover a failed read falls back, with no error page.
  it.each([
    ['a server error', json(500, {}), 'status'],
    ['a malformed body', json(200, { records: 'no' }), 'malformed'],
    ['a network failure', new Error('ECONNREFUSED'), 'network'],
  ])(
    'uses the in-code permits on %s, logged once by the reader',
    async (_, response, reason) => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {})
      expect(await resolveCropOverPermits(BASE, stubFetch(response))).toBe(
        PERMITS,
      )
      expect(error).toHaveBeenCalledTimes(1)
      expect(JSON.parse(String(error.mock.calls[0][0]))).toMatchObject({
        event: 'api_v2_fallback',
        reason,
        url: '/collections/crop-over-permits/records',
      })
      expect(warn).not.toHaveBeenCalled()
    },
  )

  it('uses the in-code permits, with no request, while the breaker is open', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    for (let i = 0; i < 3; i++)
      await resolveCropOverPermits(BASE, stubFetch(json(500, {})))
    const fetchImpl = stubFetch()
    expect(await resolveCropOverPermits(BASE, fetchImpl)).toBe(PERMITS)
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})
