/**
 * The shelter finder's records and its guidance page's lists, read from
 * api_v2's data collections at request time (#3207), so a shelter an editor
 * changes in editor_v2 shows with no deploy. The distance and route code
 * stays here and takes these as input (ADR 0140).
 *
 * Until the cutover, a collection that can't be read falls back to its
 * in-code data in `-data/`, and the citizen sees no error (ADR 0140):
 * - `VITE_API_V2_URL` unset: the in-code data, with no request.
 * - A collection api_v2 doesn't have yet (404): that collection's in-code
 *   data, and a warning line.
 * - Any other failed read (5xx, timeout, network, malformed, rejected, open
 *   breaker): that collection's in-code data. `readPublic` already logs why.
 *
 * The in-code data stays until the prod cutover; a test keeps api_v2's seed
 * records equal to it.
 */

import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { CollectionRecords } from '@/lib/api-v2-collections'
import type { RecordValue } from '@/lib/api-v2-collections'
import { apiV2Base, landingToken } from '@/lib/api-v2-page'
import { readPublic } from '@/lib/api-v2-reader'
import { EMERGENCY_SHELTERS, PARISHES } from '../-data/emergency-shelters'
import type { Shelter } from '../-data/emergency-shelters'
import {
  DISTRICT_CHAIRS,
  HURRICANE_TERMS,
  PHONE_DIRECTORY,
} from '../-data/guidance-data'
import type {
  DistrictChair,
  HurricaneTerm,
  PhoneEntry,
  PhoneGroup,
} from '../-data/guidance-data'

type Records = Array<{ record_key: string; data: Record<string, RecordValue> }>

/** The guidance page's data. */
export interface ShelterGuidance {
  shelters: Shelter[]
  districtChairs: DistrictChair[]
  hurricaneTerms: HurricaneTerm[]
  phoneDirectory: PhoneGroup[]
}

export const IN_CODE_GUIDANCE: ShelterGuidance = {
  shelters: EMERGENCY_SHELTERS,
  districtChairs: DISTRICT_CHAIRS,
  hurricaneTerms: HURRICANE_TERMS,
  phoneDirectory: PHONE_DIRECTORY,
}

/** api_v2 returns records by key: these lists keep their `order` instead. A record without one goes last. */
function byOrder(records: Records): Records {
  const order = ({ data }: Records[number]) =>
    typeof data.order === 'number' ? data.order : Number.MAX_SAFE_INTEGER
  return [...records].sort((a, b) => order(a) - order(b))
}

/**
 * Each record that parses, mapped. One that doesn't (an editor's "St Michael"
 * for "St. Michael", say) is left out, with a warning naming its fields.
 */
function mapRecords<S extends z.ZodType, T>(
  collection: string,
  records: Records,
  schema: S,
  map: (data: z.infer<S>) => T,
): T[] {
  return records.flatMap(({ record_key, data }) => {
    const parsed = schema.safeParse(data)
    if (parsed.success) return [map(parsed.data)]
    console.warn(
      JSON.stringify({
        event: 'api_v2_record_skipped',
        level: 'warn',
        collection,
        record: record_key,
        fields: parsed.error.issues.map((issue) => issue.path.join('.')),
      }),
    )
    return []
  })
}

/** A link that dials a number, such as tel:211 or tel:+12464387575: never another kind of link. */
const Tel = z.string().regex(/^tel:\+?[0-9]+$/)

const ShelterRecord = z.object({
  name: z.string(),
  parish: z.enum(PARISHES),
  category: z.union([z.literal(1), z.literal(2)]),
  ownership: z.enum(['Public', 'Privately Owned']),
  capacity: z.number(),
  water: z.boolean().optional(),
  access: z.boolean().optional(),
  restriction: z.string().optional(),
  lat: z.number().optional(),
  lon: z.number().optional(),
  address: z.string().optional(),
})

/**
 * The shelters, in their `order`. `water` and `access` are yes or no: one an
 * editor left unset is no. A shelter has a map point only with both `lat` and
 * `lon`.
 */
export function sheltersFromRecords(records: Records): Shelter[] {
  return mapRecords(
    'emergency-shelters',
    byOrder(records),
    ShelterRecord,
    (record) => ({
      name: record.name,
      parish: record.parish,
      category: record.category,
      ownership: record.ownership,
      capacity: record.capacity,
      water: record.water === true,
      access: record.access === true,
      ...(record.restriction && { restriction: record.restriction }),
      ...(record.lat !== undefined &&
        record.lon !== undefined && {
          coords: { lat: record.lat, lon: record.lon },
        }),
      ...(record.address && { address: record.address }),
    }),
  )
}

const DistrictChairRecord = z.object({
  district: z.string(),
  name: z.string(),
  number: z.string(),
  tel: Tel,
})

/** The chairpersons, A to Z by district. */
export function districtChairsFromRecords(records: Records): DistrictChair[] {
  return mapRecords(
    'deo-chairpersons',
    records,
    DistrictChairRecord,
    (chair) => chair,
  ).sort((a, b) => a.district.localeCompare(b.district))
}

const HurricaneTermRecord = z.object({
  term: z.string(),
  definition: z.string(),
})

/** The terms, in their `order`. */
export function hurricaneTermsFromRecords(records: Records): HurricaneTerm[] {
  return mapRecords(
    'hurricane-terms',
    byOrder(records),
    HurricaneTermRecord,
    (term) => term,
  )
}

const PhoneEntryRecord = z.object({
  group: z.string(),
  label: z.string(),
  target: z.string().optional(),
  number: z.string(),
  tel: Tel,
  note: z.string().optional(),
  'second-number': z.string().optional(),
  'second-tel': Tel.optional(),
  'second-note': z.string().optional(),
})

/**
 * The directory: its entries in their `order`, under their `group` heading,
 * the groups in the order of their first entry. An entry's analytics target is
 * its `target`, or `phone-directory` without one: never its record key, which
 * may name a person. Its second number shows only
 * with both `second-number` and `second-tel`.
 */
export function phoneDirectoryFromRecords(records: Records): PhoneGroup[] {
  const groups = new Map<string, PhoneEntry[]>()
  const entries = mapRecords(
    'emergency-phone-directory',
    byOrder(records),
    PhoneEntryRecord,
    (r) => ({
      group: r.group,
      entry: {
        id: r.target ?? 'phone-directory',
        label: r.label,
        contacts: [
          {
            display: r.number,
            tel: r.tel,
            ...(r.note && { note: r.note }),
          },
          ...(r['second-number'] && r['second-tel']
            ? [
                {
                  display: r['second-number'],
                  tel: r['second-tel'],
                  ...(r['second-note'] && { note: r['second-note'] }),
                },
              ]
            : []),
        ],
      },
    }),
  )
  for (const { group, entry } of entries)
    groups.set(group, [...(groups.get(group) ?? []), entry])
  return [...groups].map(([heading, groupEntries]) => ({
    heading,
    entries: groupEntries,
  }))
}

/**
 * One collection's records, mapped, or `inCode` when they can't be read. A
 * missing collection logs a warning here; `readPublic` logs every failure.
 */
async function readCollection<T>(
  base: string,
  key: string,
  fromRecords: (records: Records) => T,
  inCode: T,
  fetchImpl: typeof fetch,
  token: string | undefined,
): Promise<T> {
  const path = `/collections/${key}/records`
  const result = await readPublic(
    base,
    path,
    CollectionRecords,
    fetchImpl,
    token,
  )
  if (result.kind === 'ok') return fromRecords(result.value.records)
  if (result.reason === 'not_found') {
    console.warn(
      JSON.stringify({
        event: 'api_v2_collection_missing',
        level: 'warn',
        url: path,
      }),
    )
  }
  return inCode
}

/** The finder's shelters: the in-code ones when api_v2 isn't configured. */
export async function resolveShelters(
  base: string | null,
  fetchImpl: typeof fetch = fetch,
  token?: string,
): Promise<Shelter[]> {
  if (!base) return EMERGENCY_SHELTERS
  return readCollection(
    base,
    'emergency-shelters',
    sheltersFromRecords,
    EMERGENCY_SHELTERS,
    fetchImpl,
    token,
  )
}

/** The guidance page's data: the in-code data when api_v2 isn't configured. */
export async function resolveShelterGuidance(
  base: string | null,
  fetchImpl: typeof fetch = fetch,
  token?: string,
): Promise<ShelterGuidance> {
  if (!base) return IN_CODE_GUIDANCE
  const [shelters, districtChairs, hurricaneTerms, phoneDirectory] =
    await Promise.all([
      resolveShelters(base, fetchImpl, token),
      readCollection(
        base,
        'deo-chairpersons',
        districtChairsFromRecords,
        DISTRICT_CHAIRS,
        fetchImpl,
        token,
      ),
      readCollection(
        base,
        'hurricane-terms',
        hurricaneTermsFromRecords,
        HURRICANE_TERMS,
        fetchImpl,
        token,
      ),
      readCollection(
        base,
        'emergency-phone-directory',
        phoneDirectoryFromRecords,
        PHONE_DIRECTORY,
        fetchImpl,
        token,
      ),
    ])
  return { shelters, districtChairs, hurricaneTerms, phoneDirectory }
}

/** Server function: `resolveShelters` against the configured api_v2. */
export const getShelters = createServerFn().handler(() =>
  resolveShelters(apiV2Base(), fetch, landingToken()),
)

/** Server function: `resolveShelterGuidance` against the configured api_v2. */
export const getShelterGuidance = createServerFn().handler(() =>
  resolveShelterGuidance(apiV2Base(), fetch, landingToken()),
)
