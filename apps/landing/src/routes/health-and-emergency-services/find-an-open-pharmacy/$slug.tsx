import { createFileRoute, notFound } from '@tanstack/react-router'
import { PageShell } from '../../../components/PageShell'
import { gateOnContentUrl } from '@/lib/content-gate'
import { pageHead } from '../../../lib/page-head'
import { SITE_URL } from '../../../lib/site-url'
import { ldJsonScriptText } from '../../../lib/structured-data'
import { pharmacyJsonLd } from './-lib/json-ld'
import { getPharmacies } from './-lib/pharmacy-records'
import { findPharmacyBySlug } from './-lib/pharmacy-slug'
import { PharmacyDetailPage } from './-ui/detail-page'

const CONTENT_URL = 'health-and-emergency-services/find-an-open-pharmacy'

export const Route = createFileRoute(
  '/health-and-emergency-services/find-an-open-pharmacy/$slug',
)({
  staticData: { breadcrumbMode: 'location' },
  // Mirror the markdown service page's rollout gate, then resolve the
  // pharmacy - unknown slugs 404. The list is read at request time (#3206);
  // a failed read uses the in-code list.
  beforeLoad: ({ context }) => gateOnContentUrl(CONTENT_URL, context),
  loader: async ({ params }) => {
    const { pharmacies, lastUpdated } = await getPharmacies()
    const pharmacy = findPharmacyBySlug(pharmacies, params.slug)
    if (!pharmacy) throw notFound()
    return { pharmacy, pharmacies, lastUpdated }
  },
  head: ({ params, loaderData, match }) => {
    const pharmacy = loaderData?.pharmacy
    const isPublic = match.context.serviceLevel === 'public'
    const path = `/${CONTENT_URL}/${params.slug}`
    const head = pageHead(
      pharmacy?.name ?? 'Pharmacy',
      pharmacy
        ? `Opening hours, phone number and directions for ${pharmacy.name}, ${pharmacy.parish}, Barbados.`
        : 'Pharmacy details.',
      { noindex: !isPublic, path },
    )
    if (!pharmacy || !isPublic) return head
    return {
      ...head,
      scripts: [
        {
          type: 'application/ld+json',
          // Names and addresses are editor-typed in api_v2 (#3206).
          children: ldJsonScriptText(
            pharmacyJsonLd(pharmacy, `${SITE_URL}${path}`),
          ),
        },
      ],
    }
  },
  component: RouteComponent,
})

function RouteComponent() {
  const { pharmacy, pharmacies, lastUpdated } = Route.useLoaderData()
  return (
    <PageShell>
      <PharmacyDetailPage
        lastUpdated={lastUpdated}
        pharmacies={pharmacies}
        pharmacy={pharmacy}
      />
    </PageShell>
  )
}
