import { notFound } from '@tanstack/react-router'
import { isUrlVisible, urlLevel } from '../content/registry'
import { getApiV2Page } from './api-v2-page'
import type { ViewLevel } from './frontmatter'
import { deriveVisibilityOverlay } from './service-status'
import type { ServiceStatusEntry } from './service-status'

/**
 * Gate a static route on its owning content page at `url`, and return the
 * page's level so the route's `head` takes its `noindex` from the resolution
 * that decided the 404 (#3255).
 *
 * With api_v2 configured, the page is api_v2's (#4045): read through
 * `getApiV2Page`, so api_v2 enforces the viewer's level and the preview grant,
 * and an editor_v2 visibility change reaches the tool. No page is a 404; an
 * api_v2 failure throws, so the visitor gets the error page. Unset, it is the
 * registry's level with the runtime service_status overlay applied.
 */
export async function gateOnContentUrl(
  url: string,
  context: { level: ViewLevel; serviceStatuses: ServiceStatusEntry[] },
): Promise<{ serviceLevel: ViewLevel }> {
  if (import.meta.env.VITE_API_V2_URL) {
    const result = await getApiV2Page({ data: `/${url}` })
    if (result.kind === 'page')
      return { serviceLevel: result.page.frontmatter.visibility }
    if (
      result.kind === 'redirect' ||
      result.reason === 'not_found' ||
      result.reason === 'rejected'
    )
      throw notFound()
    throw new Error(`api_v2 ${result.reason} for /${url}`)
  }
  const overlay = deriveVisibilityOverlay(context.serviceStatuses)
  if (!isUrlVisible(url, context.level, overlay)) throw notFound()
  return { serviceLevel: urlLevel(url, overlay) }
}
