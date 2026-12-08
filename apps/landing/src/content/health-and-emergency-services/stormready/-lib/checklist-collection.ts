/**
 * The StormReady checklist's sections and items, read from api_v2's
 * `stormready-checklist-sections` and `stormready-checklist-items` data
 * collections at request time (#4081), so an item an editor changes in
 * editor_v2 shows with no deploy. The tick, save and print code stays in
 * `-ui/checklist-page.tsx` and takes these as input (ADR 0140).
 *
 * - `VITE_API_V2_URL` unset: the in-code checklist in `-data/`, as before.
 * - Either collection missing in api_v2 (404): the in-code checklist, and a
 *   warning line. The two are one list, so they are never mixed.
 * - Both there but no item to show (a collection created in editor_v2 before
 *   its records, or no item naming a section): the in-code checklist, and a
 *   warning line, rather than an empty page.
 * - Either read failing (a 5xx, timeout, network error, malformed body,
 *   rejected request or open breaker): the in-code checklist, with no error
 *   page (ADR 0140). `readPublic` logs the reason (an open breaker logs once,
 *   when it trips).
 *
 * An item's record key is its `id`, the `localStorage` key of a visitor's
 * saved tick, so it must not change. The in-code checklist stays until the
 * prod cutover (#4079); a test keeps api_v2's seed records equal to it.
 */

import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { apiV2Base, landingToken } from '@/lib/api-v2-page'
import { readPublic } from '@/lib/api-v2-reader'
import { STORMREADY_CHECKLIST } from '../-data/stormready-checklist'
import type { ChecklistSection } from '../-data/stormready-checklist'

export const SECTIONS_COLLECTION = 'stormready-checklist-sections'
export const ITEMS_COLLECTION = 'stormready-checklist-items'

/** The part of `GET /collections/:key/records` this reads; each record's data is checked below. */
const CollectionRecords = z.object({
  records: z.array(
    z.object({
      record_key: z.string(),
      data: z.record(z.string(), z.unknown()),
    }),
  ),
})

type Records = z.infer<typeof CollectionRecords>['records']

const SectionRecord = z.object({
  title: z.string(),
  hint: z.string().optional(),
  order: z.number().optional(),
})

const ItemRecord = z.object({
  label: z.string(),
  section: z.string(),
  order: z.number().optional(),
})

/** Each record that parses, with its key, in its `order`; one without an `order` goes last. */
function parsed<T extends { order?: number }>(
  records: Records,
  schema: z.ZodType<T>,
): Array<T & { id: string }> {
  return records
    .flatMap(({ record_key, data }) => {
      const result = schema.safeParse(data)
      return result.success ? [{ ...result.data, id: record_key }] : []
    })
    .sort(
      (a, b) =>
        (a.order ?? Number.MAX_SAFE_INTEGER) -
        (b.order ?? Number.MAX_SAFE_INTEGER),
    )
}

/**
 * The checklist: the sections in their `order`, each with its items in their
 * `order`. An item names its section by the section's record key. A section
 * with no items, and an item whose section isn't there, are left out.
 */
export function checklistFromRecords(
  sectionRecords: Records,
  itemRecords: Records,
): ChecklistSection[] {
  const items = parsed(itemRecords, ItemRecord)
  return parsed(sectionRecords, SectionRecord).flatMap(
    ({ id, title, hint }) => {
      const own = items
        .filter((item) => item.section === id)
        .map(({ id: itemId, label }) => ({ id: itemId, label }))
      return own.length > 0
        ? [{ id, title, ...(hint && { hint }), items: own }]
        : []
    },
  )
}

/** One collection's records, or `null` when api_v2 doesn't have it or the read fails. */
async function readRecords(
  base: string,
  key: string,
  fetchImpl: typeof fetch,
  token: string | undefined,
): Promise<Records | null> {
  const path = `/collections/${key}/records`
  const result = await readPublic(
    base,
    path,
    CollectionRecords,
    fetchImpl,
    token,
  )
  if (result.kind === 'ok') return result.value.records
  if (result.reason === 'not_found') {
    console.warn(
      JSON.stringify({
        event: 'api_v2_collection_missing',
        level: 'warn',
        url: path,
      }),
    )
  }
  return null
}

/** The checklist: the in-code one when api_v2 isn't configured, lacks or fails either collection, or gives no items. */
export async function resolveStormReadyChecklist(
  base: string | null,
  fetchImpl: typeof fetch = fetch,
  token?: string,
): Promise<ChecklistSection[]> {
  if (!base) return STORMREADY_CHECKLIST
  const [sections, items] = await Promise.all([
    readRecords(base, SECTIONS_COLLECTION, fetchImpl, token),
    readRecords(base, ITEMS_COLLECTION, fetchImpl, token),
  ])
  if (!sections || !items) return STORMREADY_CHECKLIST
  const checklist = checklistFromRecords(sections, items)
  if (checklist.length > 0) return checklist
  console.warn(
    JSON.stringify({
      event: 'api_v2_checklist_empty',
      level: 'warn',
      url: `/collections/${ITEMS_COLLECTION}/records`,
    }),
  )
  return STORMREADY_CHECKLIST
}

/** Server function: `resolveStormReadyChecklist` against the configured api_v2. */
export const getStormReadyChecklist = createServerFn().handler(() =>
  resolveStormReadyChecklist(apiV2Base(), fetch, landingToken()),
)
