import { createServerFn } from '@tanstack/react-start'
import { CollectionRecords } from '@/lib/api-v2-collections'
import type { RecordValue } from '@/lib/api-v2-collections'
import { apiV2Base, landingToken } from '@/lib/api-v2-page'
import { readPublic } from '@/lib/api-v2-reader'
import { PERMITS } from './permits'
import type { Permit } from './permits'

/**
 * The permit details (#3209), read from api_v2's `crop-over-permits` data
 * collection at request time, so an edit in editor_v2 shows with no deploy.
 * Each record is keyed by a permit's id. Which permits an event needs
 * (`conditions`) and their order (`step`, and the order of PERMITS) stay in
 * code: the in-code permits are the list, and a record only gives one its
 * details.
 *
 * Until the cutover the tool falls back to its in-code permits, and the
 * citizen sees no error (ADR 0140):
 * - `VITE_API_V2_URL` unset: the in-code permits, with no request.
 * - The collection isn't there (404, not imported yet): the in-code permits,
 *   with a warning.
 * - Any other failed read: the in-code permits. `readPublic` has logged it.
 * - A permit's record is missing (an editor deleted it) or unusable (no name,
 *   agency or lead time, or an urgency the tool doesn't know): that permit's
 *   in-code details, with a warning, so the tool still lists it.
 *
 * Records with no in-code permit are ignored: the tool can't tell when an
 * event needs them.
 */

const COLLECTION = 'crop-over-permits'
const PATH = `/collections/${COLLECTION}/records`

const URGENCIES: ReadonlyArray<Permit['urgency']> = [
  'urgent',
  'amber',
  'green',
  'normal',
]

type Details = Omit<Permit, 'id' | 'step' | 'conditions'>

const text = (value: RecordValue | undefined) =>
  typeof value === 'string' && value !== '' ? value : undefined

/** An http(s) link, or nothing: a record's link becomes an `href`. */
const link = (value: RecordValue | undefined) => {
  const url = text(value)
  return url && /^https?:\/\//i.test(url) ? url : undefined
}

/**
 * A record's permit details, or null when it lacks one the card needs. A
 * value of the wrong kind is left out, and `has-fees` left unset is no fees.
 */
export function permitDetails(
  data: Record<string, RecordValue>,
): Details | null {
  const name = text(data.name)
  const agency = text(data.agency)
  const lead = text(data.lead)
  const urgency = URGENCIES.find((u) => u === data.urgency)
  if (!name || !agency || !lead || !urgency) return null

  const website = link(data.website)
  const applyOnline = link(data['apply-online'])
  const address = text(data.address)
  const tel = text(data.phone)
  const email = text(data.email)
  const note = text(data.note)
  return {
    name,
    agency,
    ...(website && { link: website }),
    lead,
    urgency,
    hasFees: data['has-fees'] === true,
    ...(applyOnline && { applyOnline }),
    ...(address && {
      applyInPerson: {
        address,
        ...(tel && { tel }),
        ...(email && { email }),
        ...(note && { note }),
      },
    }),
    docs: Array.isArray(data.documents) ? data.documents : [],
  }
}

/**
 * The tool used in-code data: `api_v2_collection_fallback`, as the severance
 * calculator logs it (#4084), not the page reads' `api_v2_fallback`.
 */
function warn(reason: string, records?: Array<string>) {
  console.warn(
    JSON.stringify({
      event: 'api_v2_collection_fallback',
      level: 'warn',
      collection: COLLECTION,
      reason,
      ...(records && { records }),
    }),
  )
}

/** The in-code permits, each with its record's details when it has a usable one. */
export function permitsFromRecords(
  records: Array<{ record_key: string; data: Record<string, RecordValue> }>,
): Array<Permit> {
  const byKey = new Map(records.map((r) => [r.record_key, r.data]))
  const missing: Array<string> = []
  const invalid: Array<string> = []
  const permits = PERMITS.map((permit) => {
    const data = byKey.get(permit.id)
    const details = data && permitDetails(data)
    if (details) {
      const { id, step, conditions } = permit
      return { id, step, ...details, conditions }
    }
    if (data) invalid.push(permit.id)
    else missing.push(permit.id)
    return permit
  })
  if (missing.length > 0) warn('missing_record', missing)
  if (invalid.length > 0) warn('invalid_record', invalid)
  return permits
}

/** The permits with api_v2's details; see the top of this file for each case. */
export async function resolveCropOverPermits(
  base: string | null,
  fetchImpl: typeof fetch = fetch,
  token?: string,
): Promise<Array<Permit>> {
  if (!base) return PERMITS
  const result = await readPublic(
    base,
    PATH,
    CollectionRecords,
    fetchImpl,
    token,
  )
  if (result.kind === 'ok') return permitsFromRecords(result.value.records)
  if (result.reason === 'not_found') warn('not_found')
  return PERMITS
}

/** Server function: `resolveCropOverPermits` against the configured api_v2. */
export const getCropOverPermits = createServerFn().handler(() =>
  resolveCropOverPermits(apiV2Base(), fetch, landingToken()),
)
