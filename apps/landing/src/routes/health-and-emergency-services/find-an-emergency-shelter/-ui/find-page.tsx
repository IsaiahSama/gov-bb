/**
 * Emergency shelter finder — page wrapper
 * --------------------------------------------------------------
 * Page body for /health-and-emergency-services/find-an-emergency-shelter/find.
 * Renders the static heading, freshness, activation notice and source, and
 * hands the interactive list off to <ShelterFinder>. The shelters come from
 * the route's loader (-lib/shelter-data.ts).
 */

import { Heading, Link, Text } from '@govtech-bb/react'
import { format, parseISO } from 'date-fns'
import {
  SHELTERS_LAST_UPDATED,
  SHELTERS_NEXT_REVIEW,
} from '../-data/emergency-shelters'
import type { Shelter } from '../-data/emergency-shelters'
import { EMERGENCY_SHELTER_GUIDANCE_HREF } from '../-lib/routes'
import { trackCall } from '../-lib/track-call'
import { ShelterFinder } from './shelter-finder'

const DEM_TEL = 'tel:+12464387575'
const DEM_NUMBER = '438-7575'

export const TITLE = 'Search shelters'
export const description = (count: number) =>
  `Search and filter all ${count} emergency shelters in Barbados by parish, accessibility and category.`

export function FindEmergencyShelterPage({
  shelters,
}: {
  shelters: Shelter[]
}) {
  return (
    <div className="mb-l flex flex-col gap-m">
      <div className="flex flex-col gap-xs">
        <Heading as="h1">{TITLE}</Heading>
        <div className="border-blue-10 border-b-4 pb-4 text-grey-70">
          <Text as="p" size="body-sm">
            Last updated on {format(parseISO(SHELTERS_LAST_UPDATED), 'PPP')}.
            Next review: {format(parseISO(SHELTERS_NEXT_REVIEW), 'PPP')}.
          </Text>
        </div>
      </div>

      <div className="border-red-80 border-l-4 bg-red-10 px-s py-xm">
        <Text as="p">
          <strong>No shelter is currently open.</strong> This page lists every
          shelter in the 2026 booklet — not the live status. The Department of
          Emergency Management activates shelters only during a hurricane or
          tropical storm. For the official list of open shelters, listen to
          local radio, follow DEM on social media, or call DEM on{' '}
          <Link href={DEM_TEL} onClick={() => trackCall('find', 'dem')}>
            {DEM_NUMBER}
          </Link>
          .
        </Text>
      </div>

      <Text as="p" className="text-grey-70">
        Search all {shelters.length} emergency shelters in Barbados. Filter by
        parish, category and accessibility.
      </Text>

      <ShelterFinder shelters={shelters} />

      <aside
        aria-labelledby="going-to-shelter-heading"
        className="flex flex-col gap-xs border-grey-20 border-t pt-m"
      >
        <Heading as="h2" id="going-to-shelter-heading" size="h3">
          Going to a shelter?
        </Heading>
        <Text as="p">
          <Link href={EMERGENCY_SHELTER_GUIDANCE_HREF}>
            Read what to bring, shelter rules and other guidance
          </Link>{' '}
          before you leave.
        </Text>
      </aside>

      <Text as="p" className="text-grey-70" size="body-sm">
        Source: 2026 Emergency Shelter Booklet, Department of Emergency
        Management. Distance is calculated from the centre of each parish.
        Parish coordinates © OpenStreetMap contributors.
      </Text>
    </div>
  )
}
