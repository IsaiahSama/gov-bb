import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { EMERGENCY_SHELTERS } from './-data/emergency-shelters'
import { IN_CODE_GUIDANCE } from './-lib/shelter-data'
// Type-only, so the routes load after the mock below is in place.
import type * as FindRouteModule from './find'
import type * as GuidanceRouteModule from './guidance'
import type * as ShelterDataModule from './-lib/shelter-data'

// #3207: the loaders read the shelter data through server fns. A client
// navigation's call to one can fail; the page then uses the in-code data and
// the citizen sees no error (ADR 0140).
const { getShelters, getShelterGuidance } = vi.hoisted(() => ({
  getShelters: vi.fn(),
  getShelterGuidance: vi.fn(),
}))
vi.mock('./-lib/shelter-data', async (importOriginal) => ({
  ...(await importOriginal<typeof ShelterDataModule>()),
  getShelters,
  getShelterGuidance,
}))

let find: typeof FindRouteModule.Route
let guidance: typeof GuidanceRouteModule.Route
beforeAll(async () => {
  ;({ Route: find } = await import('./find'))
  ;({ Route: guidance } = await import('./guidance'))
}, 60_000)

const load = (route: { options: { loader?: unknown } }) =>
  (route.options.loader as () => Promise<unknown>)()

const READ = [{ ...EMERGENCY_SHELTERS[0], capacity: 999 }]
const READ_GUIDANCE = { ...IN_CODE_GUIDANCE, shelters: READ }

afterEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

describe('the shelter loaders', () => {
  it('load the data from the server fns when api_v2 is configured', async () => {
    vi.stubEnv('VITE_API_V2_URL', 'http://api.example')
    getShelters.mockResolvedValue(READ)
    getShelterGuidance.mockResolvedValue(READ_GUIDANCE)
    expect(await load(find)).toBe(READ)
    expect(await load(guidance)).toBe(READ_GUIDANCE)
  })

  it('use the in-code data when the server fn call fails', async () => {
    vi.stubEnv('VITE_API_V2_URL', 'http://api.example')
    getShelters.mockRejectedValue(new Error('offline'))
    getShelterGuidance.mockRejectedValue(new Error('offline'))
    expect(await load(find)).toBe(EMERGENCY_SHELTERS)
    expect(await load(guidance)).toBe(IN_CODE_GUIDANCE)
  })

  it('use the in-code data, with no server fn call, when api_v2 is not configured', async () => {
    vi.stubEnv('VITE_API_V2_URL', '')
    expect(await load(find)).toBe(EMERGENCY_SHELTERS)
    expect(await load(guidance)).toBe(IN_CODE_GUIDANCE)
    expect(getShelters).not.toHaveBeenCalled()
    expect(getShelterGuidance).not.toHaveBeenCalled()
  })
})
