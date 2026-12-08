import { STORMREADY_CHECKLIST_ITEMS } from '@api-v2-seed/stormready-checklist-items'
import { STORMREADY_CHECKLIST_SECTIONS } from '@api-v2-seed/stormready-checklist-sections'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { API_V2_TIMEOUT_MS, apiV2Breaker } from '@/lib/api-v2-reader'
import { STORMREADY_CHECKLIST } from '../-data/stormready-checklist'
import {
  checklistFromRecords,
  ITEMS_COLLECTION,
  resolveStormReadyChecklist,
  SECTIONS_COLLECTION,
} from './checklist-collection'

const BASE = 'http://api.example'

type Data = Record<string, string | number>

/** Records as api_v2 sends them: the record key is the `key` field. */
const rows = (records: Data[]) =>
  records.map((data) => ({ record_key: String(data.key), data }))

const body = (key: string, records: Data[]) => ({
  collection: { key, title: key, schema: { fields: [] } },
  records: rows(records).map((row) => ({
    ...row,
    updated_at: '2026-12-08T00:00:00.000Z',
  })),
})

const json = (status: number, value: unknown) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

/** A fetch that answers each collection from `answers`, by key. */
function stubFetch(answers: Record<string, () => Response>) {
  return vi.fn(async (url: string) => {
    const key = /\/collections\/([^/]+)\/records$/.exec(url)?.[1] ?? ''
    return answers[key]()
  }) as unknown as typeof fetch & ReturnType<typeof vi.fn>
}

const SEED_SECTIONS = STORMREADY_CHECKLIST_SECTIONS.records as Data[]
const SEED_ITEMS = STORMREADY_CHECKLIST_ITEMS.records as Data[]

const seeded = () =>
  stubFetch({
    [SECTIONS_COLLECTION]: () =>
      json(200, body(SECTIONS_COLLECTION, SEED_SECTIONS)),
    [ITEMS_COLLECTION]: () => json(200, body(ITEMS_COLLECTION, SEED_ITEMS)),
  })

/** Every line `spies` logged, parsed. */
const logged = (...spies: Array<ReturnType<typeof vi.spyOn>>) =>
  spies.flatMap((spy) =>
    spy.mock.calls.map(
      ([line]: unknown[]) => JSON.parse(String(line)) as unknown,
    ),
  )

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  apiV2Breaker.reset()
})

describe('the api_v2 seed records', () => {
  it('keep every item id the in-code checklist has: they are saved ticks', () => {
    const inCodeIds = STORMREADY_CHECKLIST.flatMap((section) =>
      section.items.map((item) => item.id),
    )
    expect(SEED_ITEMS.map((item) => item.key)).toEqual(inCodeIds)
  })

  it('are the in-code checklist: the same sections and items, in the same order', () => {
    expect(checklistFromRecords(rows(SEED_SECTIONS), rows(SEED_ITEMS))).toEqual(
      STORMREADY_CHECKLIST,
    )
  })

  it('name the collections landing reads', () => {
    expect(STORMREADY_CHECKLIST_SECTIONS.key).toBe(SECTIONS_COLLECTION)
    expect(STORMREADY_CHECKLIST_ITEMS.key).toBe(ITEMS_COLLECTION)
  })
})

describe('checklistFromRecords', () => {
  it('puts sections and items in their order, whatever order api_v2 sends', () => {
    const sections = rows([
      { key: 'b', title: 'B', order: 2 },
      { key: 'a', title: 'A', hint: 'Hint', order: 1 },
    ])
    const items = rows([
      { key: 'a2', label: 'A2', section: 'a', order: 2 },
      { key: 'b1', label: 'B1', section: 'b', order: 1 },
      { key: 'a1', label: 'A1', section: 'a', order: 1 },
    ])
    expect(checklistFromRecords(sections, items)).toEqual([
      {
        id: 'a',
        title: 'A',
        hint: 'Hint',
        items: [
          { id: 'a1', label: 'A1' },
          { id: 'a2', label: 'A2' },
        ],
      },
      { id: 'b', title: 'B', items: [{ id: 'b1', label: 'B1' }] },
    ])
  })

  it('puts a record without an order last', () => {
    const sections = rows([{ key: 'a', title: 'A' }])
    const items = rows([
      { key: 'x', label: 'X', section: 'a' },
      { key: 'y', label: 'Y', section: 'a', order: 5 },
    ])
    expect(
      checklistFromRecords(sections, items)[0].items.map((item) => item.id),
    ).toEqual(['y', 'x'])
  })

  it('leaves out an item without a label or a known section, and a section with no items', () => {
    const sections = rows([
      { key: 'a', title: 'A', order: 1 },
      { key: 'empty', title: 'Empty', order: 2 },
      { key: 'untitled', order: 3 },
    ])
    const items = rows([
      { key: 'a1', label: 'A1', section: 'a', order: 1 },
      { key: 'a2', section: 'a', order: 2 },
      { key: 'gone', label: 'Gone', section: 'removed', order: 1 },
      { key: 'u1', label: 'U1', section: 'untitled', order: 1 },
    ])
    expect(checklistFromRecords(sections, items)).toEqual([
      { id: 'a', title: 'A', items: [{ id: 'a1', label: 'A1' }] },
    ])
  })
})

describe('resolveStormReadyChecklist', () => {
  it('is the in-code checklist, with no request, when api_v2 is not configured', async () => {
    const fetchImpl = seeded()
    await expect(resolveStormReadyChecklist(null, fetchImpl)).resolves.toBe(
      STORMREADY_CHECKLIST,
    )
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('reads both collections with the landing token', async () => {
    const fetchImpl = seeded()
    await expect(
      resolveStormReadyChecklist(BASE, fetchImpl, 'landing-token'),
    ).resolves.toEqual(STORMREADY_CHECKLIST)
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
      `${BASE}/collections/${SECTIONS_COLLECTION}/records`,
      `${BASE}/collections/${ITEMS_COLLECTION}/records`,
    ])
    expect(fetchImpl.mock.calls[0][1].headers).toEqual({
      'x-landing-token': 'landing-token',
    })
  })

  it('shows an edited item on the next read, with no deploy', async () => {
    let label = 'Manual can opener'
    const fetchImpl = stubFetch({
      [SECTIONS_COLLECTION]: () =>
        json(200, body(SECTIONS_COLLECTION, SEED_SECTIONS)),
      [ITEMS_COLLECTION]: () =>
        json(
          200,
          body(
            ITEMS_COLLECTION,
            SEED_ITEMS.map((item) =>
              item.key === 'f2' ? { ...item, label } : item,
            ),
          ),
        ),
    })
    const f2 = async () =>
      (await resolveStormReadyChecklist(BASE, fetchImpl))
        .flatMap((section) => section.items)
        .find((item) => item.id === 'f2')?.label

    expect(await f2()).toBe('Manual can opener')
    label = 'Manual can opener (not electric)'
    expect(await f2()).toBe('Manual can opener (not electric)')
  })

  it.each([SECTIONS_COLLECTION, ITEMS_COLLECTION])(
    'is the in-code checklist, with a warning, when api_v2 has no %s collection',
    async (missing) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const fetchImpl = stubFetch({
        [SECTIONS_COLLECTION]: () =>
          missing === SECTIONS_COLLECTION
            ? json(404, {})
            : json(200, body(SECTIONS_COLLECTION, [])),
        [ITEMS_COLLECTION]: () =>
          missing === ITEMS_COLLECTION
            ? json(404, {})
            : json(200, body(ITEMS_COLLECTION, [])),
      })
      await expect(resolveStormReadyChecklist(BASE, fetchImpl)).resolves.toBe(
        STORMREADY_CHECKLIST,
      )
      expect(warn).toHaveBeenCalledWith(
        JSON.stringify({
          event: 'api_v2_collection_missing',
          level: 'warn',
          url: `/collections/${missing}/records`,
        }),
      )
    },
  )

  it('is the in-code checklist, with a warning, when the collections have no item to show', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const fetchImpl = stubFetch({
      [SECTIONS_COLLECTION]: () =>
        json(200, body(SECTIONS_COLLECTION, SEED_SECTIONS)),
      [ITEMS_COLLECTION]: () => json(200, body(ITEMS_COLLECTION, [])),
    })
    await expect(resolveStormReadyChecklist(BASE, fetchImpl)).resolves.toBe(
      STORMREADY_CHECKLIST,
    )
    expect(warn).toHaveBeenCalledWith(
      JSON.stringify({
        event: 'api_v2_checklist_empty',
        level: 'warn',
        url: `/collections/${ITEMS_COLLECTION}/records`,
      }),
    )
  })

  it.each([
    ['a 500', () => json(500, {}), 'status'],
    ['a 401', () => json(401, {}), 'rejected'],
    ['a malformed answer', () => json(200, { records: 'nope' }), 'malformed'],
    [
      'a network error',
      (): Response => {
        throw new TypeError('fetch failed')
      },
      'network',
    ],
  ])(
    'is the in-code checklist on %s, with no error page',
    async (_, answer, reason) => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {})
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const fetchImpl = stubFetch({
        [SECTIONS_COLLECTION]: answer,
        [ITEMS_COLLECTION]: () => json(200, body(ITEMS_COLLECTION, SEED_ITEMS)),
      })
      await expect(resolveStormReadyChecklist(BASE, fetchImpl)).resolves.toBe(
        STORMREADY_CHECKLIST,
      )
      // readPublic's line, and no second one from this reader.
      expect(logged(warn, error)).toEqual([
        expect.objectContaining({
          event: 'api_v2_fallback',
          reason,
          url: `/collections/${SECTIONS_COLLECTION}/records`,
        }),
      ])
    },
  )

  it(`is the in-code checklist when api_v2 doesn't answer in ${API_V2_TIMEOUT_MS} ms`, async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const fetchImpl = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise((_resolve, reject) =>
          init?.signal?.addEventListener('abort', () =>
            reject(init.signal?.reason),
          ),
        ),
    )
    const checklist = resolveStormReadyChecklist(BASE, fetchImpl)
    await vi.advanceTimersByTimeAsync(API_V2_TIMEOUT_MS)
    await expect(checklist).resolves.toBe(STORMREADY_CHECKLIST)
    // One line for each collection's read.
    expect(logged(warn, error)).toEqual([
      expect.objectContaining({ event: 'api_v2_fallback', reason: 'timeout' }),
      expect.objectContaining({ event: 'api_v2_fallback', reason: 'timeout' }),
    ])
  })

  it('is the in-code checklist, with no request, while the api_v2 breaker is open', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const down = stubFetch({
      [SECTIONS_COLLECTION]: () => json(500, {}),
      [ITEMS_COLLECTION]: () => json(500, {}),
    })
    // Two reads per call, so two calls count four failures; three open it.
    for (let i = 0; i < 2; i++) await resolveStormReadyChecklist(BASE, down)
    error.mockClear()
    warn.mockClear()
    const fetchImpl = seeded()
    await expect(resolveStormReadyChecklist(BASE, fetchImpl)).resolves.toBe(
      STORMREADY_CHECKLIST,
    )
    expect(fetchImpl).not.toHaveBeenCalled()
    // The breaker logged once, when it opened; a refused read logs nothing.
    expect(logged(warn, error)).toEqual([])
  })
})
