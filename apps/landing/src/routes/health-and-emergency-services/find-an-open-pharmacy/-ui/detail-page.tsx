/**
 * Pharmacy detail page - the canonical, shareable page for one pharmacy.
 * --------------------------------------------------------------
 * Body for /health-and-emergency-services/find-an-open-pharmacy/<slug>.
 * Single column in the house shape (max-w-2xl, 56→40→20/16px register),
 * like every sibling content surface: identity → actions → hours → guidance →
 * contact and provenance. Everything except the status line is static and
 * server-rendered, so a shared link is fully useful without JavaScript.
 */

import { Heading, Link, LinkButton, Text } from '@govtech-bb/react'
import { format, parseISO } from 'date-fns'
import { useEffect, useState } from 'react'
import type { Pharmacy } from '../-data/pharmacies'
import { barbadosWallClock, isBankHoliday } from '../-lib/opening-hours'
import {
  DRUG_SERVICE_PHONE,
  mapsUrl,
  telHref,
  whatsappHref,
} from '../-lib/routes'
import { trackPharmacyAction } from '../-lib/tool-events'
import { Caveat } from './caveat'
import { MapPinIcon } from './icons'
import { SlipsAccepted } from './slips-accepted'
import { CostChip, StatusLine, StatusSkeleton } from './status-pill'
import { WeeklyHoursRows } from './weekly-hours'

export function PharmacyDetailPage({
  pharmacy,
  pharmacies,
  lastUpdated,
}: {
  pharmacy: Pharmacy
  /** Every pharmacy, for the nearest one that takes a slip. */
  pharmacies: ReadonlyArray<Pharmacy>
  /** `YYYY-MM-DD`. */
  lastUpdated: string
}) {
  // Post-mount only, so server and hydration markup match (same approach as
  // the finder). Ticks each minute so the status stays honest.
  const [now, setNow] = useState<Date | null>(null)
  useEffect(() => {
    setNow(new Date())
    const timer = setInterval(() => setNow(new Date()), 60_000)
    return () => clearInterval(timer)
  }, [])

  const today = now ? barbadosWallClock(now).weekday : null
  const hasPlace = pharmacy.parish !== 'All parishes'
  const whatsapp = whatsappHref(pharmacy)

  return (
    <div className="mb-l flex max-w-2xl flex-col gap-m">
      <div className="flex flex-col gap-xs">
        <Heading as="h1">{pharmacy.name}</Heading>
        <div className="border-blue-10 border-b-4 pb-4 text-grey-70">
          <Text as="p" size="body-sm">
            Last updated on {format(parseISO(lastUpdated), 'PPP')}.
          </Text>
        </div>
        <div className="min-h-5">
          {now ? (
            <StatusLine now={now} pharmacy={pharmacy} />
          ) : (
            <StatusSkeleton />
          )}
        </div>
        <CostChip pharmacy={pharmacy} />
        <Text as="p" className="inline-flex items-baseline gap-2">
          <MapPinIcon />
          {pharmacy.address}
        </Text>
      </div>

      {pharmacy.pppStatus === 'not-participating' && (
        <Caveat>
          This pharmacy does not participate in the Drug Service subsidy. Ask
          the pharmacy about medication costs before you travel.
        </Caveat>
      )}
      {pharmacy.pppStatus === 'unconfirmed' && (
        <Caveat tone="confidence">
          Contact the Drug Service to confirm this branch's participation before
          relying on subsidised medication here.
        </Caveat>
      )}

      <div className="flex flex-wrap items-center gap-s">
        {hasPlace && (
          <LinkButton
            external
            href={mapsUrl(pharmacy)}
            onClick={() => trackPharmacyAction('directions', pharmacy)}
          >
            Get directions
          </LinkButton>
        )}
        {pharmacy.phone && (
          <LinkButton
            href={telHref(pharmacy.phone)}
            onClick={() => trackPharmacyAction('call', pharmacy)}
            variant="secondary"
          >
            Call {pharmacy.phone}
          </LinkButton>
        )}
      </div>
      {!pharmacy.phone && (
        <Text as="p">
          No number listed. Call the Drug Service on{' '}
          <Link
            href={telHref(DRUG_SERVICE_PHONE)}
            onClick={() => trackPharmacyAction('call-drug-service', pharmacy)}
          >
            {DRUG_SERVICE_PHONE}
          </Link>
          .
        </Text>
      )}

      <section aria-labelledby="opening-times" className="flex flex-col gap-s">
        <Heading as="h2" id="opening-times">
          Opening times
        </Heading>
        {pharmacy.hours ? (
          <WeeklyHoursRows
            hours={pharmacy.hours}
            today={today}
            todayIsHoliday={now ? isBankHoliday(now) : false}
            bankHolidayHours={pharmacy.bankHolidayHours}
          />
        ) : (
          <Caveat tone="confidence">
            Opening hours have not been confirmed. Call before you go.
          </Caveat>
        )}
        {pharmacy.notes && <Caveat tone="confidence">{pharmacy.notes}</Caveat>}
        <div className="border-blue-40 border-l-4 bg-blue-10 px-s py-xm">
          <Text as="p">
            <strong>Public holidays:</strong> many pharmacies close or shorten
            their hours on public holidays. Call before you go.
          </Text>
        </div>
      </section>

      <SlipsAccepted pharmacies={pharmacies} pharmacy={pharmacy} />

      <Caveat>
        <strong>If your prescription is refused:</strong> contact the Drug
        Service if you need help checking your entitlement. Call{' '}
        <Link
          href={telHref(DRUG_SERVICE_PHONE)}
          onClick={() => trackPharmacyAction('call-drug-service', pharmacy)}
        >
          {DRUG_SERVICE_PHONE}
        </Link>
        .
      </Caveat>

      <section
        aria-labelledby="contact-and-help"
        className="flex flex-col gap-s"
      >
        <Heading as="h2" id="contact-and-help">
          Contact and help
        </Heading>
        {pharmacy.phone && (
          <Text as="p">
            Telephone:{' '}
            <Link
              href={telHref(pharmacy.phone)}
              onClick={() => trackPharmacyAction('call', pharmacy)}
            >
              {pharmacy.phone}
            </Link>
          </Text>
        )}
        {pharmacy.phoneExtension && (
          <Text as="p">
            Dial extension {pharmacy.phoneExtension} after calling.
          </Text>
        )}
        {pharmacy.additionalPhones?.map((phone) => (
          <Text as="p" key={phone}>
            Alternative telephone:{' '}
            <Link
              href={telHref(phone)}
              onClick={() => trackPharmacyAction('call', pharmacy)}
            >
              {phone}
            </Link>
          </Text>
        ))}
        {whatsapp && (
          <Caveat tone="channel">
            <Link external href={whatsapp}>
              Order prescription via WhatsApp (opens in a new tab)
            </Link>
          </Caveat>
        )}
        <Text as="p" className="text-grey-70" size="body-sm">
          Opening hours and Drug Service participation can change. Call ahead to
          confirm.
        </Text>
      </section>
    </div>
  )
}
