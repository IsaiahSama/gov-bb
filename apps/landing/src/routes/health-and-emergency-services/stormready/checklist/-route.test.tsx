import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { findPage, isSubPage } from '@/content/registry'
import type { ChecklistSection } from '@/content/health-and-emergency-services/stormready/-data/stormready-checklist'
import {
  DESCRIPTION,
  TITLE,
} from '@/content/health-and-emergency-services/stormready/-ui/checklist-page'
import { collectSitemapEntries } from '@/lib/sitemap'
import type { ServiceStatusEntry } from '@/lib/service-status'
import type { Route as ChecklistRoute } from './route'
import { META } from './-meta'

// #4080: the StormReady checklist is a tool with its own route, gated on its
// own content page, and is listed through its `-meta.ts` as it was through
// the `.tsx` content page it replaces.

const { getStormReadyChecklist } = vi.hoisted(() => ({
  getStormReadyChecklist: vi.fn(),
}))

vi.mock(
  '@/content/health-and-emergency-services/stormready/-lib/checklist-collection',
  () => ({ getStormReadyChecklist }),
)

// HelpfulBox reads the router, which a bare render has none of.
vi.mock('@/components/HelpfulBox', () => ({
  HelpfulBox: () => createElement('aside', { id: 'helpful-box' }),
}))

const KEY = 'health-and-emergency-services/stormready/checklist'
const SECTIONS: ChecklistSection[] = [
  { id: 'water', title: 'Water', items: [{ id: 'w1', label: 'Water' }] },
]
const NOINDEX = { name: 'robots', content: 'noindex' }

type Hook = (args: unknown) => unknown
let route: typeof ChecklistRoute
beforeAll(async () => {
  ;({ Route: route } = await import('./route'))
}, 60_000)

// The registry gate. #4045 adds an api_v2 one, which lib/content-gate.ts tests.
beforeEach(() => {
  vi.stubEnv('VITE_API_V2_URL', '')
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  getStormReadyChecklist.mockReset()
})

// Awaited, so a gate that returns a promise and one that throws both work.
async function gate(level: string, serviceStatuses: ServiceStatusEntry[]) {
  return (await (route.options.beforeLoad as Hook)({
    context: { level, serviceStatuses },
  })) as Record<string, unknown>
}

async function headFor(level: string, serviceStatuses: ServiceStatusEntry[]) {
  const context = {
    level,
    serviceStatuses,
    ...(await gate(level, serviceStatuses)),
  }
  return (route.options.head as Hook)({ match: { context } }) as {
    meta: unknown[]
    links?: unknown[]
  }
}

describe('StormReady checklist route', () => {
  it('copies its title and description from the page', () => {
    expect(META.title).toBe(TITLE)
    expect(META.description).toBe(DESCRIPTION)
  })

  it('is a sub-page of StormReady at the same url, in the sitemap', () => {
    const page = findPage(KEY)
    expect(page?.url).toBe(KEY)
    expect(isSubPage(page!)).toBe(true)
    expect(collectSitemapEntries().map((entry) => entry.path)).toContain(
      `/${KEY}`,
    )
  })

  it('is public and indexable, with its canonical url', async () => {
    expect(await gate('public', [])).toEqual({ serviceLevel: 'public' })
    const head = await headFor('public', [])
    expect(head.meta).toContainEqual({
      title: 'Household preparation checklist | Government of Barbados',
    })
    expect(head.meta).not.toContainEqual(NOINDEX)
    expect(head.links).toEqual([
      { rel: 'canonical', href: expect.stringMatching(`/${KEY}$`) },
    ])
  })

  it('404s for the public and is noindexed when service_status puts it in Preview', async () => {
    const serviceStatuses: ServiceStatusEntry[] = [[KEY, 'disabled']]
    await expect(gate('public', serviceStatuses)).rejects.toMatchObject({
      isNotFound: true,
    })
    const head = await headFor('preview', serviceStatuses)
    expect(head.meta).toContainEqual(NOINDEX)
    expect(head.links).toBeUndefined()
  })

  it('404s for the public when service_status puts StormReady in Preview', async () => {
    await expect(
      gate('public', [
        ['health-and-emergency-services/stormready', 'disabled'],
      ]),
    ).rejects.toMatchObject({ isNotFound: true })
  })

  it('reads its sections from api_v2 when it is configured (#4081)', async () => {
    vi.stubEnv('VITE_API_V2_URL', 'http://api.example')
    getStormReadyChecklist.mockResolvedValue(SECTIONS)
    expect(await (route.options.loader as Hook)({})).toEqual(SECTIONS)
    expect(getStormReadyChecklist).toHaveBeenCalledOnce()
  })

  it('makes no server fn call when api_v2 is not configured', async () => {
    expect(await (route.options.loader as Hook)({})).toBeUndefined()
    expect(getStormReadyChecklist).not.toHaveBeenCalled()
  })

  it('renders the sections its loader read', async () => {
    const component = route.options.component as (() => null) & {
      preload?: () => Promise<void>
    }
    await component.preload?.()
    vi.spyOn(route, 'useLoaderData').mockReturnValue(SECTIONS as never)
    const html = renderToStaticMarkup(createElement(component))
    expect(html).toContain('w1')
  })

  it('renders the checklist, and leaves "Was this helpful?" out of the print', async () => {
    // The build splits the component out, so load it before a sync render.
    const component = route.options.component as (() => null) & {
      preload?: () => Promise<void>
    }
    await component.preload?.()
    vi.spyOn(route, 'useLoaderData').mockReturnValue(undefined as never)
    const html = renderToStaticMarkup(createElement(component))
    expect(html).toContain(`<h1 class=`)
    expect(html).toContain(TITLE)
    expect(html).toMatch(
      /<div class="govbb-width-container print:hidden"><aside id="helpful-box">/,
    )
  })
})
