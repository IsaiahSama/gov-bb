import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'

// #3145: as in forms-a11y.yml (apps/forms/e2e/helpers/a11y.ts), only serious
// and critical WCAG A/AA violations fail; the WCAG version is the one
// CLAUDE.md names.
const WCAG_TAGS = [
  'wcag2a',
  'wcag2aa',
  'wcag21a',
  'wcag21aa',
  'wcag22a',
  'wcag22aa',
]
const BLOCKING = new Set(['serious', 'critical'])

/**
 * Loads `url` on `landing` and returns one line per serious or critical axe
 * violation, or null when the page answers 404. A gated `/start` step 404s on
 * purpose (the visibility check asserts it), so a 404 is not scanned, rather
 * than scanning landing's error page in its place. Any other status but 200 is
 * a problem: content-source skips feature routes, so nothing else would catch
 * a feature route that 5xxs.
 */
export async function a11yProblems(
  page: Page,
  landing: string,
  url: string,
): Promise<string[] | null> {
  const response = await page.goto(`${landing}${url}`)
  const status = response?.status()
  if (status === 404) return null
  if (status !== 200)
    return [`${url}: HTTP ${status ?? 'no response'}, not scanned`]
  const { violations } = await new AxeBuilder({ page })
    .withTags(WCAG_TAGS)
    .analyze()
  return violations
    .filter(({ impact }) => impact && BLOCKING.has(impact))
    .map(({ impact, id, help, helpUrl, nodes }) => {
      const targets = nodes.slice(0, 5).map((node) => node.target.join(' '))
      return `${url}: [${impact}] ${id}: ${help} (${targets.join(', ')}) ${helpUrl}`
    })
}
