import { createFileRoute } from '@tanstack/react-router'
import { pageHead } from '../../../lib/page-head'
import { EMERGENCY_SHELTERS, SHELTER_COUNT } from './-data/emergency-shelters'
import { getShelters } from './-lib/shelter-data'
import { description, FindEmergencyShelterPage, TITLE } from './-ui/find-page'

export const Route = createFileRoute(
  '/health-and-emergency-services/find-an-emergency-shelter/find',
)({
  // The shelters, read at request time (#3207). With api_v2 unset, the
  // in-code ones, with no server fn call. The server fn never throws, but a
  // client navigation's call to it can: the in-code ones then (ADR 0140).
  loader: () =>
    import.meta.env.VITE_API_V2_URL
      ? getShelters().catch(() => EMERGENCY_SHELTERS)
      : EMERGENCY_SHELTERS,
  head: ({ match, loaderData }) =>
    pageHead(TITLE, description(loaderData?.length ?? SHELTER_COUNT), {
      noindex: match.context.serviceLevel !== 'public',
    }),
  component: FindPage,
})

function FindPage() {
  return <FindEmergencyShelterPage shelters={Route.useLoaderData()} />
}
