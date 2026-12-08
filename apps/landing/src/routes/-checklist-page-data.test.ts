import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import type { ChecklistSection } from '../content/health-and-emergency-services/stormready/-data/stormready-checklist'
import type * as ApiV2PageModule from '../lib/api-v2-page'
// Type-only, so it erases at runtime and the route loads after the mocks.
import type * as ContentRouteModule from './$'

/**
 * The StormReady checklist's sections reach its component through the
 * catch-all (#4081): `$`'s loader runs the page's own `loader`, which reads
 * api_v2 only when it is configured, and sends the result as `pageData`.
 */

const SECTIONS: ChecklistSection[] = [
  { id: 'water', title: 'Water', items: [{ id: 'w1', label: 'Water' }] },
]

const { getStormReadyChecklist } = vi.hoisted(() => ({
  getStormReadyChecklist: vi.fn(),
}))

vi.mock(
  '../content/health-and-emergency-services/stormready/-lib/checklist-collection',
  () => ({ getStormReadyChecklist }),
)

// api_v2 has no page at this address: the registry's page is served.
vi.mock('../lib/api-v2-page', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiV2PageModule>()),
  getApiV2Page: async () => ({ kind: 'miss', reason: 'not_found' }),
}))

vi.mock('../lib/available-forms', () => ({
  getAvailableForms: async () => [],
  getMaintenanceForms: async () => [],
  getClosedForms: async () => [],
}))

let Route: typeof ContentRouteModule.Route

beforeAll(async () => {
  ;({ Route } = await import('./$'))
}, 60_000)

// Braces: a function beforeEach returns is run as its teardown.
beforeEach(() => {
  getStormReadyChecklist.mockResolvedValue(SECTIONS)
})

afterEach(() => {
  vi.unstubAllEnvs()
  getStormReadyChecklist.mockReset()
})

// SAFETY: `$`'s loader reads only `params._splat` and `context.{level,
// serviceStatuses, categoryTree}`.
const load = () =>
  (Route.options.loader as (a: unknown) => Promise<Record<string, unknown>>)({
    params: { _splat: 'health-and-emergency-services/stormready/checklist' },
    context: {
      level: 'public',
      serviceStatuses: [],
      categoryTree: { kind: 'disabled' },
    },
  })

describe("the checklist's data through the catch-all", () => {
  it('sends the sections read from api_v2 as pageData', async () => {
    vi.stubEnv('VITE_API_V2_URL', 'http://api.example')
    const data = await load()
    expect(data).toMatchObject({ kind: 'page', pageData: SECTIONS })
    expect(getStormReadyChecklist).toHaveBeenCalledOnce()
  })

  it('makes no server fn call when api_v2 is not configured', async () => {
    vi.stubEnv('VITE_API_V2_URL', '')
    const data = await load()
    expect(data).toMatchObject({ kind: 'page' })
    expect(data.pageData).toBeUndefined()
    expect(getStormReadyChecklist).not.toHaveBeenCalled()
  })
})
