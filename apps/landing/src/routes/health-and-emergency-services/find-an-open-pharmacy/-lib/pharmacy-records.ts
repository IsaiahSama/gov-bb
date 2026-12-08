/**
 * The finder's pharmacies, read from api_v2's `pharmacies` data collection at
 * request time (#3206), so an edit in editor_v2 shows on the finder and the
 * detail pages with no deploy. The filters, opening-hours logic, distance
 * sort and JSON-LD stay here and take the list as input.
 *
 * With `VITE_API_V2_URL` unset, the in-code list (-data/pharmacies.json) is
 * used as before. Set, any failed read uses the in-code list too, so the
 * citizen sees no error (ADR 0140, until the cutover): a 404 (the collection
 * isn't imported yet) logs `api_v2_collection_missing`, and `readPublic`
 * logs every other failure itself.
 *
 * A record is flat (ADR 0140): each weekday's hours are one text field,
 * `hours-mon` to `hours-sun`, holding `Closed` or 24-hour ranges separated by
 * commas (`08:00-15:00, 18:45-21:00`). No day field at all means the hours
 * aren't confirmed. `bank-holiday-hours` is the same; absent is unknown.
 */

import { createServerFn } from '@tanstack/react-start'
import { CollectionRecords } from '@/lib/api-v2-collections'
import type { RecordValue } from '@/lib/api-v2-collections'
import { apiV2Base, landingToken } from '@/lib/api-v2-page'
import { readPublic } from '@/lib/api-v2-reader'
import {
  PARISHES,
  PHARMACIES,
  PHARMACIES_LAST_UPDATED,
  WEEKDAYS,
} from '../-data/pharmacies'
import type {
  Pharmacy,
  PharmacyType,
  PppStatus,
  TimeRange,
  Weekday,
} from '../-data/pharmacies'
import { BARBADOS_TIME_ZONE, toMinutes } from './opening-hours'

const PHARMACIES_COLLECTION = 'pharmacies'

/** The pharmacies a page shows, and the day they last changed (`YYYY-MM-DD`). */
export interface PharmacyList {
  pharmacies: ReadonlyArray<Pharmacy>
  lastUpdated: string
}

const TYPES: ReadonlyArray<PharmacyType> = ['government', 'private']
const PPP_STATUSES: ReadonlyArray<PppStatus> = [
  'participating',
  'not-participating',
  'unconfirmed',
  'not-applicable',
]
const PLACES: ReadonlyArray<Pharmacy['parish']> = [...PARISHES, 'All parishes']

const OPENS = /^([01]\d|2[0-3]):[0-5]\d$/
const CLOSES = /^(([01]\d|2[0-3]):[0-5]\d|24:00)$/

/**
 * A day's ranges from its text: `[]` for `Closed`, or each `HH:MM-HH:MM`,
 * earliest first and not overlapping. Null when the text isn't that.
 */
export function parseRanges(value: string): Array<TimeRange> | null {
  if (/^closed$/i.test(value.trim())) return []
  const ranges: Array<TimeRange> = []
  let previousClose = -1
  for (const part of value.split(',')) {
    const [opens = '', closes = '', extra] = part
      .split(/[-–]/)
      .map((time) => time.trim())
    if (extra !== undefined || !OPENS.test(opens) || !CLOSES.test(closes))
      return null
    if (toMinutes(opens) < previousClose) return null
    if (toMinutes(opens) >= toMinutes(closes)) return null
    previousClose = toMinutes(closes)
    ranges.push({ opens, closes })
  }
  return ranges
}

const text = (value: RecordValue | undefined) =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined

/** Ignores case and full stops, so `st michael` is `St. Michael`. */
const loose = (value: string) => value.toLowerCase().replaceAll('.', '')

const oneOf = <T extends string>(
  value: RecordValue | undefined,
  allowed: ReadonlyArray<T>,
) => {
  const given = text(value)
  return given === undefined
    ? undefined
    : allowed.find((item) => loose(item) === loose(given))
}

function warn(record: string, problem: string) {
  console.warn(
    JSON.stringify({
      event: 'pharmacy_record_invalid',
      level: 'warn',
      record,
      problem,
    }),
  )
}

/** The week's hours: undefined when no day is set, null when any day can't be read. */
function weeklyHours(
  data: Record<string, RecordValue>,
): Record<Weekday, Array<TimeRange>> | undefined | null {
  const days = WEEKDAYS.map((day) => data[`hours-${day}`])
  if (days.every((value) => value === undefined)) return undefined
  const hours: Partial<Record<Weekday, Array<TimeRange>>> = {}
  for (const [index, day] of WEEKDAYS.entries()) {
    const value = days[index]
    const ranges = typeof value === 'string' ? parseRanges(value) : null
    if (!ranges) return null
    hours[day] = ranges
  }
  return hours as Record<Weekday, Array<TimeRange>>
}

/**
 * A record as the finder's `Pharmacy`, or null (with a warning) when it has
 * no name or address, or a type, participation or parish the finder doesn't
 * know. Hours that can't be read are left out, with a warning, so the
 * pharmacy shows as "hours not confirmed".
 */
export function pharmacyFromRecord(
  slug: string,
  data: Record<string, RecordValue>,
): Pharmacy | null {
  const name = text(data.name)
  const address = text(data.address)
  const type = oneOf(data.type, TYPES)
  const pppStatus = oneOf(data['ppp-status'], PPP_STATUSES)
  const parish = oneOf(data.parish, PLACES)
  if (!name || !address || !type || !pppStatus || !parish) {
    warn(slug, 'needs a name, address, type, ppp-status and parish it knows')
    return null
  }

  const hours = weeklyHours(data)
  if (hours === null) warn(slug, 'hours-mon to hours-sun not all readable')
  const bankHolidayHours =
    typeof data['bank-holiday-hours'] === 'string'
      ? parseRanges(data['bank-holiday-hours'])
      : undefined
  if (bankHolidayHours === null) warn(slug, 'bank-holiday-hours not readable')
  const phoneExtension = text(data['phone-extension'])
  const whatsapp = text(data.whatsapp)
  const routes = text(data.routes)
  const notes = text(data.notes)
  const { 'additional-phones': additionalPhones, lat, lon } = data

  return {
    slug,
    name,
    type,
    pppStatus,
    parish,
    address,
    phone: text(data.phone) ?? '',
    ...(phoneExtension && { phoneExtension }),
    ...(Array.isArray(additionalPhones) &&
      additionalPhones.length > 0 && { additionalPhones }),
    ...(hours && { hours }),
    ...(bankHolidayHours && { bankHolidayHours }),
    ...(typeof lat === 'number' &&
      typeof lon === 'number' && { coords: { lat, lon } }),
    ...(notes && { notes }),
    ...(routes && { routes }),
    ...(whatsapp && { whatsapp }),
  }
}

const BARBADOS_DAY = new Intl.DateTimeFormat('en-CA', {
  timeZone: BARBADOS_TIME_ZONE,
})

/**
 * The records as pharmacies, and the Barbados day the newest one changed on
 * (the in-code date when no record carries one). A deletion isn't dated:
 * api_v2 keeps no time for it.
 */
export function pharmacyList(
  records: Array<{
    record_key: string
    data: Record<string, RecordValue>
    updated_at?: string
  }>,
): PharmacyList {
  const pharmacies: Array<Pharmacy> = []
  let newest = Number.NEGATIVE_INFINITY
  for (const { record_key, data, updated_at } of records) {
    const pharmacy = pharmacyFromRecord(record_key, data)
    if (!pharmacy) continue
    pharmacies.push(pharmacy)
    const changed = Date.parse(updated_at ?? '')
    if (changed > newest) newest = changed
  }
  return {
    pharmacies,
    lastUpdated: Number.isFinite(newest)
      ? BARBADOS_DAY.format(newest)
      : PHARMACIES_LAST_UPDATED,
  }
}

/** The in-code list, for when api_v2 isn't configured or has no collection. */
const IN_CODE: PharmacyList = {
  pharmacies: PHARMACIES,
  lastUpdated: PHARMACIES_LAST_UPDATED,
}

/** The pharmacies from api_v2, or the in-code list (see the top of this file). */
export async function resolvePharmacies(
  base: string | null,
  fetchImpl: typeof fetch = fetch,
  landingToken?: string,
): Promise<PharmacyList> {
  if (!base) return IN_CODE
  const path = `/collections/${PHARMACIES_COLLECTION}/records`
  const result = await readPublic(
    base,
    path,
    CollectionRecords,
    fetchImpl,
    landingToken,
  )
  if (result.kind === 'ok') return pharmacyList(result.value.records)
  if (result.reason === 'not_found')
    console.warn(
      JSON.stringify({
        event: 'api_v2_collection_missing',
        level: 'warn',
        url: path,
      }),
    )
  return IN_CODE
}

/** Server function: `resolvePharmacies` against the configured api_v2. */
export const getPharmacies = createServerFn().handler(() =>
  resolvePharmacies(apiV2Base(), fetch, landingToken()),
)
