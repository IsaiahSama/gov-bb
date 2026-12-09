import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { findPage, isVisible } from '@/content/registry'
import { collectSitemapEntries } from '@/lib/sitemap'
import { deriveVisibilityOverlay } from '@/lib/service-status'
import type { ServiceStatusEntry } from '@/lib/service-status'
import type { Route as FinderRoute } from './find'
import type { Route as DetailRoute } from './$slug'
import { PHARMACIES, PHARMACIES_LAST_UPDATED } from './-data/pharmacies'
import { getPharmacies } from './-lib/pharmacy-records'
import type * as PharmacyRecords from './-lib/pharmacy-records'

// The loaders read the list through a server fn: here, the in-code list.
vi.mock('./-lib/pharmacy-records', async (importOriginal) => {
  const actual = await importOriginal<typeof PharmacyRecords>()
  return {
    ...actual,
    getPharmacies: vi.fn(() => actual.resolvePharmacies(null)),
  }
})

const service = 'health-and-emergency-services/find-an-open-pharmacy'
const enabled: ServiceStatusEntry[] = [[service, 'enabled']]

let finder: typeof FinderRoute
let detail: typeof DetailRoute
beforeAll(async () => {
  ;({ Route: finder } = await import('./find'))
  ;({ Route: detail } = await import('./$slug'))
}, 60_000)

// The registry gate; api_v2's is covered in lib/content-gate.test.ts (#4045).
beforeEach(() => {
  vi.stubEnv('VITE_API_V2_URL', '')
})

function call(hook: unknown, args: unknown) {
  return (hook as (args: unknown) => Record<string, unknown>)(args)
}

function gate(route: { options: { beforeLoad?: unknown } }, args: unknown) {
  return (
    route.options.beforeLoad as (
      args: unknown,
    ) => Promise<Record<string, unknown>>
  )(args)
}

describe('pharmacy publication', () => {
  it.each([
    'health-and-emergency-services/free-or-subsidised-medication',
    'health-and-emergency-services/prescription-colours',
  ])('publishes supporting page %s without status overrides', (url) => {
    const page = findPage(url)!
    expect(page).toBeDefined()
    expect(isVisible(page, 'public')).toBe(true)
    expect(collectSitemapEntries().map((entry) => entry.path)).toContain(
      `/${url}`,
    )
  })

  it('uses effective public visibility for gates, canonical tags and structured data', async () => {
    for (const route of [finder, detail]) {
      const context = await gate(route, {
        context: { level: 'public', serviceStatuses: enabled },
      })
      const params = { slug: 'winston-scott-polyclinic' }
      const loaderData =
        route === detail
          ? await call(detail.options.loader, { params })
          : undefined
      const head = call(route.options.head, {
        loaderData,
        params,
        match: { context },
      })
      expect(context.serviceLevel).toBe('public')
      expect(head.meta).not.toContainEqual({
        name: 'robots',
        content: 'noindex',
      })
      expect(head.links).toEqual([
        expect.objectContaining({ rel: 'canonical' }),
      ])
      if (route === detail)
        expect(head.scripts).toEqual([
          expect.objectContaining({ type: 'application/ld+json' }),
        ])
    }
    const paths = collectSitemapEntries(deriveVisibilityOverlay(enabled)).map(
      (e) => e.path,
    )
    for (const [key] of enabled) expect(paths).toContain(`/${key}`)
    expect(paths).toContain(`/${service}/find`)
    for (const pharmacy of PHARMACIES)
      expect(paths).toContain(`/${service}/${pharmacy.slug}`)
    expect(paths).toContain(`/${service}/market-hill-dispensary`)
  })

  it('keeps withdrawn services private throughout the route family', async () => {
    for (const serviceStatuses of [[[service, 'disabled']]]) {
      for (const route of [finder, detail]) {
        await expect(
          gate(route, {
            context: { level: 'public', serviceStatuses },
          }),
        ).rejects.toBeDefined()
        const context = await gate(route, {
          context: { level: 'preview', serviceStatuses },
        })
        const params = { slug: 'winston-scott-polyclinic' }
        const loaderData =
          route === detail
            ? await call(detail.options.loader, { params })
            : undefined
        const head = call(route.options.head, {
          loaderData,
          params,
          match: { context },
        })
        expect(head.meta).toContainEqual({ name: 'robots', content: 'noindex' })
        expect(head).not.toHaveProperty('links')
        expect(head).not.toHaveProperty('scripts')
      }
    }
    const paths = collectSitemapEntries(
      deriveVisibilityOverlay([[service, 'disabled']]),
    ).map((e) => e.path)
    expect(paths.some((path) => path.startsWith(`/${service}`))).toBe(false)
  })

  // #3793: each page's `noindex` (and the detail page's JSON-LD) comes from
  // the level its 404 check works out.
  describe.each(['find', '$slug'])(
    '%s noindex follows the 404 check',
    (name) => {
      const NOINDEX = { name: 'robots', content: 'noindex' }
      const params = { slug: 'winston-scott-polyclinic' }
      const route = () => (name === 'find' ? finder : detail)

      // A route's `match.context` carries its own `beforeLoad` return value.
      async function gateAt(
        level: string,
        serviceStatuses: ServiceStatusEntry[],
      ) {
        const context: Record<string, unknown> = {
          level,
          serviceStatuses,
          ...(await gate(route(), {
            context: { level, serviceStatuses },
          })),
        }
        const loaderData =
          name === '$slug'
            ? await call(detail.options.loader, { params })
            : undefined
        const head = call(route().options.head, {
          loaderData,
          params,
          match: { context },
        })
        return { context, head }
      }

      it('is indexable at the public level', async () => {
        const { context, head } = await gateAt('public', enabled)
        expect(context.serviceLevel).toBe('public')
        expect(head.meta).not.toContainEqual(NOINDEX)
        const path = name === 'find' ? 'find' : params.slug
        expect(head.links).toEqual([
          {
            rel: 'canonical',
            href: expect.stringMatching(new RegExp(`/${service}/${path}$`)),
          },
        ])
        if (name === '$slug')
          expect(head.scripts).toEqual([
            expect.objectContaining({ type: 'application/ld+json' }),
          ])
      })

      it('stays indexable for a preview viewer when the service is public', async () => {
        const { head } = await gateAt('preview', enabled)
        expect(head.meta).not.toContainEqual(NOINDEX)
      })

      it('404s for the public and is noindexed when service_status puts it in Preview', async () => {
        const serviceStatuses: ServiceStatusEntry[] = [[service, 'disabled']]
        await expect(
          gate(route(), {
            context: { level: 'public', serviceStatuses },
          }),
        ).rejects.toMatchObject({ isNotFound: true })
        const { context, head } = await gateAt('preview', serviceStatuses)
        expect(context.serviceLevel).toBe('preview')
        expect(head.meta).toContainEqual(NOINDEX)
        expect(head).not.toHaveProperty('scripts')
      })
    },
  )

  it('resolves pharmacies without hours and returns not found for unknown slugs', async () => {
    for (const slug of [
      'market-hill-dispensary',
      'holborn-pharmacy',
      'dasae-pharmacy-sparman-clinic',
    ]) {
      await expect(
        call(detail.options.loader, {
          params: { slug },
        }),
      ).resolves.toMatchObject({ pharmacy: { slug } })
    }
    await expect(
      call(detail.options.loader, {
        params: { slug: 'unknown-pharmacy' },
      }),
    ).rejects.toMatchObject({ isNotFound: true })
  })

  // #3206: names now come from api_v2 records an editor types.
  it('escapes an editor-typed name in the detail page JSON-LD', async () => {
    const name = '</script><script>alert(1)</script>'
    const pharmacy = { ...PHARMACIES[0]!, name, address: '<b>&</b>' }
    vi.mocked(getPharmacies).mockResolvedValueOnce({
      pharmacies: [pharmacy],
      lastUpdated: PHARMACIES_LAST_UPDATED,
    })
    const params = { slug: pharmacy.slug }
    const context = await gate(detail, {
      context: { level: 'public', serviceStatuses: enabled },
    })
    const head = call(detail.options.head, {
      loaderData: await call(detail.options.loader, { params }),
      params,
      match: { context },
    })
    const [script] = head.scripts as Array<{ children: string }>
    expect(script!.children).not.toMatch(/<\/script|<|>|&/i)
    expect(JSON.parse(script!.children)).toMatchObject({
      name,
      address: expect.objectContaining({ streetAddress: '<b>&</b>' }),
    })
  })
})
