import { createFileRoute } from '@tanstack/react-router'
import { HelpfulBox } from '@/components/HelpfulBox'
import { StormReadyChecklistPage } from '@/content/health-and-emergency-services/stormready/-ui/checklist-page'
import { gateOnContentUrl } from '@/lib/content-gate'
import { pageHead } from '@/lib/page-head'
import { META } from './-meta'

// The StormReady household checklist, a tool (#3239). It gates on its own
// page, not on StormReady's: the page is a sub-page of StormReady, so api_v2
// already hides it with its parent, and an editor can hide it on its own.
export const Route = createFileRoute(
  '/health-and-emergency-services/stormready/checklist',
)({
  staticData: { breadcrumbMode: 'location' },
  beforeLoad: ({ context }) => gateOnContentUrl(META.url, context),
  head: ({ match }) =>
    pageHead(META.title, META.description, {
      noindex: match.context.serviceLevel !== 'public',
      path: `/${META.url}`,
    }),
  component: ChecklistRoute,
})

// The catch-all's page chrome, which it rendered this page in before it had
// a route: unlike `PageShell`, "Was this helpful?" is left out of the print.
function ChecklistRoute() {
  return (
    <>
      <div className="govbb-width-container govbb-main-wrapper">
        <StormReadyChecklistPage />
      </div>
      <div className="govbb-width-container print:hidden">
        <HelpfulBox className="mb-4 lg:mb-16" />
      </div>
    </>
  )
}
