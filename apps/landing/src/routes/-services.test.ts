import { createElement } from 'react'
import type { ComponentType } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ServicesRouteModule from './services'
import type * as RegistryModule from '../content/registry'

const siteMocks = vi.hoisted(() => ({
  getApiV2CatalogEntries: vi.fn(),
}))
vi.mock('../lib/api-v2-site', () => siteMocks)
// Both read the router; the page body is what's under test.
vi.mock('../components/ServiceSearch', () => ({ ServiceSearch: () => null }))
vi.mock('../components/HelpfulBox', () => ({ HelpfulBox: () => null }))

const entry = (url: string, digital: boolean, stage: string | null) => ({
  url,
  title: url,
  description: null,
  digital,
  stage,
})

// Load the route once; the content graph is slow to transform on CI.
let Route: typeof ServicesRouteModule.Route
beforeAll(async () => {
  ;({ Route } = await import('./services'))
}, 60_000)

beforeEach(() => {
  vi.clearAllMocks()
})

const load = (categoryTree: unknown) =>
  (Route.options.loader as (a: unknown) => Promise<unknown>)({
    context: { categoryTree },
  })

describe('/services loader (#3244)', () => {
  it('lists the api_v2 alpha pages in api_v2 mode', async () => {
    siteMocks.getApiV2CatalogEntries.mockResolvedValue([
      entry('/x/new-digital', true, 'alpha'),
      entry('/x/new-info', false, 'alpha'),
      entry('/terms', false, null),
    ])
    expect(await load({ kind: 'found', categories: [] })).toEqual([
      {
        title: '/x/new-digital',
        href: '/x/new-digital',
        slug: 'x/new-digital',
        digital: true,
      },
      {
        title: '/x/new-info',
        href: '/x/new-info',
        slug: 'x/new-info',
        digital: false,
      },
    ])
  })

  it.each(['/\\outside.test/page', '/\t/outside.test/page'])(
    'keeps a catalog link on-site for an unsafe stored URL %j',
    async (url) => {
      siteMocks.getApiV2CatalogEntries.mockResolvedValue([
        entry(url, true, 'alpha'),
      ])
      expect(await load({ kind: 'found', categories: [] })).toEqual([
        expect.objectContaining({ href: '/' }),
      ])
    },
  )

  it('leaves the static list in place when api_v2 is off', async () => {
    expect(await load({ kind: 'disabled' })).toBeNull()
    expect(siteMocks.getApiV2CatalogEntries).not.toHaveBeenCalled()
  })
})

describe('/services page (#3244)', () => {
  // The start plugin code-splits the component; load it before a sync render.
  let component: ComponentType
  beforeAll(async () => {
    const lazy = Route.options.component as ComponentType & {
      preload?: () => Promise<void>
    }
    await lazy.preload?.()
    component = lazy
  })

  const render = (items: unknown) => {
    vi.spyOn(Route, 'useRouteContext').mockReturnValue({
      level: 'public',
      serviceStatuses: [],
    })
    vi.spyOn(Route, 'useLoaderData').mockReturnValue(items)
    return renderToStaticMarkup(createElement(component))
  }

  it('renders the api_v2 list with its label and event', () => {
    const html = render([
      {
        title: 'New digital',
        href: '/x/new-digital',
        slug: 'x/new-digital',
        digital: true,
      },
    ])
    expect(html).toContain('data-umami-event="service-click"')
    expect(html).toContain('data-umami-event-slug="x/new-digital"')
    expect(html).toContain('Digital service')
    expect(html.match(/<li/g)).toHaveLength(1)
  })

  // An empty api_v2 list replaces the static one, never falls back to it.
  it('shows no services for an empty api_v2 list', () => {
    expect(render([])).toContain('No alpha services yet.')
  })
})

// #4016: the static list, which live serves, must hold every tool, labelled
// and ordered like the rest, and drop one hidden by its service status.
describe('/services static list (#4016)', () => {
  let component: ComponentType
  let registry: typeof RegistryModule
  beforeAll(async () => {
    const lazy = Route.options.component as ComponentType & {
      preload?: () => Promise<void>
    }
    await lazy.preload?.()
    component = lazy
    registry = await import('../content/registry')
  })

  type Listed = { href: string; title: string; label: string }
  const listed = (serviceStatuses: unknown[] = []): Listed[] => {
    vi.spyOn(Route, 'useRouteContext').mockReturnValue({
      level: 'public',
      serviceStatuses,
    })
    vi.spyOn(Route, 'useLoaderData').mockReturnValue(null)
    const html = renderToStaticMarkup(createElement(component))
    return [...html.matchAll(/<li[^>]*>(.*?)<\/li>/g)].map(([, item]) => ({
      href: /href="([^"]*)"/.exec(item!)![1]!,
      title: /<a[^>]*>([^<]*)<\/a>/.exec(item!)![1]!,
      label: /<p[^>]*>([^<]*)<\/p>/.exec(item!)![1]!,
    }))
  }

  const TOOLS = [
    ['Check bank holiday dates', '/bank-holiday-calendar'],
    [
      'Check for water outages in your area',
      '/health-and-emergency-services/water-outages',
    ],
    [
      'Find an emergency shelter',
      '/health-and-emergency-services/find-an-emergency-shelter',
    ],
    ['StormReady Barbados', '/health-and-emergency-services/stormready'],
  ] as const

  it.each(TOOLS)('lists %s as a digital service', (title, href) => {
    expect(listed()).toContainEqual({ title, href, label: 'Digital service' })
  })

  it('keeps the list in A to Z order', () => {
    const titles = listed().map((item) => item.title)
    expect(titles).toEqual([...titles].sort((a, b) => a.localeCompare(b)))
  })

  it('leaves out a tool its service status hides from the public', () => {
    const hrefs = listed([
      ['health-and-emergency-services/water-outages', 'disabled'],
    ]).map((item) => item.href)
    expect(hrefs).not.toContain('/health-and-emergency-services/water-outages')
    expect(hrefs).toContain('/bank-holiday-calendar')
  })

  // A tool that drops off the directory is invisible to anyone browsing it, so
  // every public service page must be listed without a second list (#4016).
  it('lists every public service page', () => {
    const hrefs = new Set(listed().map((item) => item.href))
    const missing = registry.PAGES.filter(
      (page) =>
        page.frontmatter.categories.length > 0 &&
        !registry.isSubPage(page) &&
        registry.isVisible(page, 'public'),
    )
      .map((page) => `/${page.url}`)
      .filter((href) => !hrefs.has(href))
    expect(missing).toEqual([])
  })
})
