import type { ChecklistSection } from './-data/stormready-checklist'
import { getStormReadyChecklist } from './-lib/checklist-collection'
import {
  DESCRIPTION,
  StormReadyChecklistPage,
  TITLE,
} from './-ui/checklist-page'

/**
 * Interactive household checklist — a co-located content page in the StormReady
 * service folder, beside index.md and its -ui/-data. It renders its own title
 * and layout, so the catch-all route renders it bare inside the page shell (see
 * registry `selfRendered`). Visibility is gated by the catch-all like any
 * content page; document head comes from `meta`.
 */
export const meta = {
  title: TITLE,
  description: DESCRIPTION,
  visibility: 'public',
} as const

/**
 * The checklist's sections, read from api_v2 at request time (#4081); the
 * catch-all runs this and passes the result as `data`. With api_v2 unset,
 * nothing, so the page shows the in-code checklist with no server fn call.
 */
export const loader = async (): Promise<ChecklistSection[] | undefined> =>
  import.meta.env.VITE_API_V2_URL ? getStormReadyChecklist() : undefined

export default function StormReadyChecklist({
  data,
}: {
  data?: Awaited<ReturnType<typeof loader>>
}) {
  return <StormReadyChecklistPage sections={data} />
}
