import { DEO_CHAIRPERSONS } from '@api-v2-seed/deo-chairpersons'
import { EMERGENCY_PHONE_DIRECTORY } from '@api-v2-seed/emergency-phone-directory'
import { EMERGENCY_SHELTERS as SEED_SHELTERS } from '@api-v2-seed/emergency-shelters'
import { HURRICANE_TERMS as SEED_TERMS } from '@api-v2-seed/hurricane-terms'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RecordValue } from '@/lib/api-v2-collections'
import { apiV2Breaker } from '@/lib/api-v2-reader'
import { EMERGENCY_SHELTERS } from '../-data/emergency-shelters'
import {
  DISTRICT_CHAIRS,
  HURRICANE_TERMS,
  PHONE_DIRECTORY,
} from '../-data/guidance-data'
import {
  districtChairsFromRecords,
  hurricaneTermsFromRecords,
  IN_CODE_GUIDANCE,
  phoneDirectoryFromRecords,
  resolveShelterGuidance,
  resolveShelters,
  sheltersFromRecords,
} from './shelter-data'

const BASE = 'http://api.example'

type Data = Record<string, RecordValue>

/** Records as api_v2 sends them: by record key, whatever order they were written in. */
const asServed = (records: Data[]) =>
  records
    .map((data) => ({ record_key: String(data.key), data }))
    .sort((a, b) => a.record_key.localeCompare(b.record_key))

const body = (key: string, records: Data[]) => ({
  collection: { key, schema: { fields: [] } },
  records: asServed(records),
})

const json = (status: number, value: unknown) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

/** A fetch that answers each collection's records from `answers`, by key. */
function stubFetch(answers: Record<string, () => Response | Error>) {
  return vi.fn(async (url: string) => {
    const key = /\/collections\/([^/]+)\/records$/.exec(url)?.[1] ?? ''
    const answer = answers[key]?.() ?? json(404, {})
    if (answer instanceof Error) throw answer
    return answer
  }) as unknown as typeof fetch & ReturnType<typeof vi.fn>
}

const COMBERMERE: Data = {
  key: 'combermere-school',
  name: 'Combermere School',
  parish: 'St. Michael',
  category: 1,
  ownership: 'Public',
  capacity: 120,
  water: true,
  access: true,
  order: 12,
}

beforeEach(() => apiV2Breaker.reset())
afterEach(() => vi.restoreAllMocks())

describe("api_v2's seed records (#3207)", () => {
  it('give the same shelters as the in-code data, in the same order', () => {
    expect(sheltersFromRecords(asServed(SEED_SHELTERS.records))).toEqual(
      EMERGENCY_SHELTERS,
    )
  })

  it('give the same district chairpersons', () => {
    expect(
      districtChairsFromRecords(asServed(DEO_CHAIRPERSONS.records)),
    ).toEqual(DISTRICT_CHAIRS)
  })

  it('give the same hurricane terms', () => {
    expect(hurricaneTermsFromRecords(asServed(SEED_TERMS.records))).toEqual(
      HURRICANE_TERMS,
    )
  })

  it('give the same phone directory', () => {
    expect(
      phoneDirectoryFromRecords(asServed(EMERGENCY_PHONE_DIRECTORY.records)),
    ).toEqual(PHONE_DIRECTORY)
  })
})

describe('sheltersFromRecords', () => {
  it('reads an unset water or access as no', () => {
    const { water: _water, access: _access, ...unset } = COMBERMERE
    expect(sheltersFromRecords(asServed([unset]))).toMatchObject([
      { water: false, access: false },
    ])
  })

  it('gives a map point only with both lat and lon', () => {
    const [both, latOnly] = sheltersFromRecords(
      asServed([
        { ...COMBERMERE, lat: 13.1, lon: -59.6 },
        { ...COMBERMERE, key: 'z', lat: 13.1, order: 13 },
      ]),
    )
    expect(both.coords).toEqual({ lat: 13.1, lon: -59.6 })
    expect(latOnly).not.toHaveProperty('coords')
  })

  it('leaves out a record it cannot show, and logs which fields are wrong', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(
      sheltersFromRecords(
        asServed([
          { ...COMBERMERE, key: 'a', parish: 'Atlantis' },
          { ...COMBERMERE, key: 'b', category: 3 },
          { ...COMBERMERE, key: 'c', capacity: 'many' },
        ]),
      ),
    ).toEqual([])
    expect(warn.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual(
      [
        ['a', 'parish'],
        ['b', 'category'],
        ['c', 'capacity'],
      ].map(([record, field]) => ({
        event: 'api_v2_record_skipped',
        level: 'warn',
        collection: 'emergency-shelters',
        record,
        fields: [field],
      })),
    )
  })
})

describe('phoneDirectoryFromRecords', () => {
  it("groups entries under their heading in their first entry's order", () => {
    const entry = (key: string, group: string, order: number): Data => ({
      key,
      group,
      label: key,
      number: '211',
      tel: 'tel:211',
      order,
    })
    const directory = phoneDirectoryFromRecords(
      asServed([
        entry('a', 'Second', 2),
        entry('b', 'First', 1),
        entry('c', 'First', 3),
      ]),
    )
    expect(
      directory.map((g) => [g.heading, g.entries.map((e) => e.label)]),
    ).toEqual([
      ['First', ['b', 'c']],
      ['Second', ['a']],
    ])
  })
})

describe('phone links', () => {
  const chair = (tel: string): Data => ({
    key: 'st-thomas',
    district: 'St. Thomas',
    name: 'A chairperson',
    number: '232-9853',
    tel,
  })

  it.each([
    'https://example.com',
    'javascript:alert(1)',
    'tel:211;x',
    'sms:211',
  ])(
    'leaves out a record whose phone link %s does not dial a number',
    (tel) => {
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      expect(districtChairsFromRecords(asServed([chair(tel)]))).toEqual([])
      const entry: Data = {
        key: 'police',
        group: 'Emergency services',
        label: 'Police',
        target: 'police',
        number: '211',
        tel: 'tel:211',
        'second-number': '430-7100',
        'second-tel': tel,
      }
      expect(phoneDirectoryFromRecords(asServed([entry]))).toEqual([])
    },
  )

  it('sends a neutral analytics target, never the record key, for an entry without one', () => {
    const [group] = phoneDirectoryFromRecords(
      asServed([
        {
          key: 'jane-doe',
          group: 'Emergency services',
          label: 'Jane Doe',
          number: '211',
          tel: 'tel:211',
        },
      ]),
    )
    expect(group.entries[0].id).toBe('phone-directory')
  })
})

describe('resolveShelters', () => {
  it('gives the in-code shelters, with no request, when api_v2 is not configured', async () => {
    const fetchImpl = stubFetch({})
    expect(await resolveShelters(null, fetchImpl)).toBe(EMERGENCY_SHELTERS)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('reads the collection on every request, so an editor change shows with no deploy', async () => {
    let capacity = 120
    const fetchImpl = stubFetch({
      'emergency-shelters': () =>
        json(200, body('emergency-shelters', [{ ...COMBERMERE, capacity }])),
    })
    expect(await resolveShelters(BASE, fetchImpl, 'token')).toMatchObject([
      { name: 'Combermere School', capacity: 120 },
    ])
    capacity = 150
    expect(await resolveShelters(BASE, fetchImpl, 'token')).toMatchObject([
      { name: 'Combermere School', capacity: 150 },
    ])
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(fetchImpl.mock.calls[0][0]).toBe(
      `${BASE}/collections/emergency-shelters/records`,
    )
  })

  it('gives the in-code shelters and logs a warning when api_v2 has no collection yet', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await resolveShelters(BASE, stubFetch({}))).toBe(EMERGENCY_SHELTERS)
    expect(JSON.parse(String(warn.mock.calls[0][0]))).toEqual({
      event: 'api_v2_collection_missing',
      level: 'warn',
      url: '/collections/emergency-shelters/records',
    })
  })

  it.each([
    ['a server error', () => json(500, {})],
    ['a request api_v2 rejects', () => json(400, {})],
    ['a network failure', () => new TypeError('fetch failed')],
    ['a malformed body', () => json(200, { records: 'no' })],
  ])(
    'gives the in-code shelters on %s, so the citizen sees no error (ADR 0140)',
    async (_, answer) => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {})
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      expect(
        await resolveShelters(
          BASE,
          stubFetch({ 'emergency-shelters': answer }),
        ),
      ).toBe(EMERGENCY_SHELTERS)
      // readPublic logs why, once; nothing here adds a second line.
      const lines = [...error.mock.calls, ...warn.mock.calls].map(([line]) =>
        JSON.parse(String(line)),
      )
      expect(lines).toEqual([
        expect.objectContaining({
          event: 'api_v2_fallback',
          url: '/collections/emergency-shelters/records',
        }),
      ])
    },
  )

  it('gives the in-code shelters, with no request, while the breaker is open', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const failing = stubFetch({ 'emergency-shelters': () => json(500, {}) })
    for (let i = 0; i < 3; i++) await resolveShelters(BASE, failing)
    const fetchImpl = stubFetch({})
    expect(await resolveShelters(BASE, fetchImpl)).toBe(EMERGENCY_SHELTERS)
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})

describe('resolveShelterGuidance', () => {
  it('gives the in-code data, with no request, when api_v2 is not configured', async () => {
    const fetchImpl = stubFetch({})
    expect(await resolveShelterGuidance(null, fetchImpl)).toBe(IN_CODE_GUIDANCE)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('reads each collection, and uses the in-code data for one api_v2 has no collection for', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const term = { key: 'eye', term: 'Eye', definition: 'The calm centre.' }
    const guidance = await resolveShelterGuidance(
      BASE,
      stubFetch({
        'emergency-shelters': () =>
          json(200, body('emergency-shelters', [COMBERMERE])),
        'hurricane-terms': () => json(200, body('hurricane-terms', [term])),
        'emergency-phone-directory': () =>
          json(
            200,
            body(
              'emergency-phone-directory',
              EMERGENCY_PHONE_DIRECTORY.records,
            ),
          ),
      }),
    )
    expect(guidance.shelters.map((s) => s.name)).toEqual(['Combermere School'])
    expect(guidance.hurricaneTerms).toEqual([
      { term: 'Eye', definition: 'The calm centre.' },
    ])
    expect(guidance.phoneDirectory).toEqual(PHONE_DIRECTORY)
    expect(guidance.districtChairs).toBe(DISTRICT_CHAIRS)
  })

  it('uses the in-code data for one collection that fails, and api_v2 for the rest', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const term = { key: 'eye', term: 'Eye', definition: 'The calm centre.' }
    const guidance = await resolveShelterGuidance(
      BASE,
      stubFetch({
        'emergency-shelters': () =>
          json(200, body('emergency-shelters', [COMBERMERE])),
        'deo-chairpersons': () => json(503, {}),
        'hurricane-terms': () => json(200, body('hurricane-terms', [term])),
      }),
    )
    expect(guidance.shelters.map((s) => s.name)).toEqual(['Combermere School'])
    expect(guidance.districtChairs).toBe(DISTRICT_CHAIRS)
    expect(guidance.hurricaneTerms).toEqual([
      { term: 'Eye', definition: 'The calm centre.' },
    ])
  })
})
