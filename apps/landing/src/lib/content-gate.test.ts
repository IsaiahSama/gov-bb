import { beforeEach, describe, expect, it, vi } from 'vitest'
import { REASONS } from './api-v2-log'
import { gateOnContentUrl } from './content-gate'

// #4045: with api_v2 configured, a tool route's gate is the api_v2 page at
// its parent url, read through `getApiV2Page` so the preview grant applies.
const v2Mocks = vi.hoisted(() => ({ getApiV2Page: vi.fn() }))
vi.mock('./api-v2-page', () => v2Mocks)

beforeEach(() => vi.clearAllMocks())

const NIS =
  'money-financial-support/national-insurance-for-self-employed-workers'
const PUBLIC = { level: 'public' as const, serviceStatuses: [] }
const page = (visibility: 'public' | 'preview') => ({
  kind: 'page',
  page: { frontmatter: { visibility } },
})

describe('gateOnContentUrl with VITE_API_V2_URL set', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_API_V2_URL', 'http://api.example')
  })

  it('reads the parent page from api_v2', async () => {
    v2Mocks.getApiV2Page.mockResolvedValue(page('public'))
    await expect(gateOnContentUrl(NIS, PUBLIC)).resolves.toEqual({
      serviceLevel: 'public',
    })
    expect(v2Mocks.getApiV2Page).toHaveBeenCalledWith({ data: `/${NIS}` })
  })

  it('takes the level from the page, so a preview page is noindexed', async () => {
    v2Mocks.getApiV2Page.mockResolvedValue(page('preview'))
    await expect(
      gateOnContentUrl(NIS, { level: 'preview', serviceStatuses: [] }),
    ).resolves.toEqual({ serviceLevel: 'preview' })
  })

  it('ignores the service_status overlay: the page row decides', async () => {
    v2Mocks.getApiV2Page.mockResolvedValue(page('public'))
    await expect(
      gateOnContentUrl(NIS, {
        level: 'public',
        serviceStatuses: [[NIS, 'disabled']],
      }),
    ).resolves.toEqual({ serviceLevel: 'public' })
  })

  // The catch-all's classification (#4044): a `static-fallback` miss is a
  // failure, any other miss is "no page".
  const reasons = (fallback: boolean) =>
    Object.entries(REASONS)
      .filter(([, r]) => (r.source === 'static-fallback') === fallback)
      .map(([reason]) => reason)

  it.each([
    ...reasons(false).map((reason) => ({ kind: 'miss', reason })),
    { kind: 'redirect', to: '/elsewhere', cacheControl: null },
  ])('404s on $kind $reason', async (result) => {
    v2Mocks.getApiV2Page.mockResolvedValue(result)
    await expect(gateOnContentUrl(NIS, PUBLIC)).rejects.toMatchObject({
      isNotFound: true,
    })
  })

  it.each(reasons(true))(
    'throws an Error on a %s miss, so the visitor gets the error page',
    async (reason) => {
      v2Mocks.getApiV2Page.mockResolvedValue({ kind: 'miss', reason })
      await expect(gateOnContentUrl(NIS, PUBLIC)).rejects.toThrow(
        `api_v2 ${reason} for /${NIS}`,
      )
    },
  )
})

describe('gateOnContentUrl with VITE_API_V2_URL unset', () => {
  it('uses the registry and never asks api_v2', async () => {
    vi.stubEnv('VITE_API_V2_URL', '')
    await expect(
      gateOnContentUrl('business-trade/crop-over-permits', PUBLIC),
    ).resolves.toEqual({ serviceLevel: 'public' })
    await expect(
      gateOnContentUrl('business-trade/crop-over-permits', {
        level: 'public',
        serviceStatuses: [['crop-over-permits', 'disabled']],
      }),
    ).rejects.toMatchObject({ isNotFound: true })
    expect(v2Mocks.getApiV2Page).not.toHaveBeenCalled()
  })
})
