import { QueryClient, dehydrate, hydrate } from '@tanstack/react-query'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { resolveViewLevel } from '../lib/preview'
import type * as ApiV2Categories from '../lib/api-v2-categories'

// The root beforeLoad resolves the viewer level + service statuses through the
// router's QueryClient. Mock the two server functions so we can assert how
// often they are actually invoked across navigations.
const previewMocks = vi.hoisted(() => ({
  resolveViewLevel: vi.fn(
    async (): Promise<Awaited<ReturnType<typeof resolveViewLevel>>> => ({
      level: 'public',
    }),
  ),
  // Real value from preview.ts — __root imports it to cap the view-level cache.
  COOKIE_MAX_AGE_SECONDS: 4 * 60 * 60,
}))
vi.mock('../lib/preview', () => previewMocks)

const statusMocks = vi.hoisted(() => ({
  getServiceStatuses: vi.fn(async () => [] as [string, string][]),
}))
vi.mock('../lib/service-status', () => statusMocks)

// The real tree read settles at once without an api_v2 URL. A test sets
// `treeGate` to hold it in flight, as a slow api_v2 would.
const treeMocks = vi.hoisted(() => ({
  treeGate: undefined as Promise<void> | undefined,
}))
vi.mock('../lib/api-v2-categories', async (importOriginal) => {
  const actual = await importOriginal<typeof ApiV2Categories>()
  return {
    ...actual,
    categoryTreeQuery: () => {
      const query = actual.categoryTreeQuery()
      return {
        ...query,
        queryFn: async () => {
          await treeMocks.treeGate
          return query.queryFn()
        },
      }
    },
  }
})

type Head = (arg: { matches: unknown[] }) => {
  scripts?: Record<string, unknown>[]
}

type BeforeLoad = (arg: {
  context: { queryClient: QueryClient }
  location: { search: Record<string, unknown> }
}) => Promise<{ level: string; serviceStatuses: unknown[] }>

// Resolved once in beforeAll, not per test. Importing `__root` pulls the whole
// route + content graph through Vite's transform, which on a loaded CI runner
// takes longer than the 5s default `testTimeout` — and a test that times out
// mid-flight lands its `resolveViewLevel` call after the next test's
// `clearAllMocks`, so the cold import failed this file's first two tests
// together. The hook gets its own generous timeout and every test then sees a
// warm module.
let beforeLoad: BeforeLoad
let head: Head
beforeAll(async () => {
  // __root reads the Umami website id when it loads; set one so its head
  // includes the Umami script tag.
  vi.stubEnv('VITE_UMAMI_WEBSITE_ID', 'test-website-id')
  const { Route } = await import('./__root')
  beforeLoad = Route.options.beforeLoad as unknown as BeforeLoad
  head = Route.options.head as unknown as Head
  vi.unstubAllEnvs()
}, 60_000)

const freshClient = () =>
  new QueryClient({ defaultOptions: { queries: { retry: false } } })

beforeEach(() => {
  vi.clearAllMocks()
  treeMocks.treeGate = undefined
})

describe('root beforeLoad context resolution', () => {
  it('resolves the level and service statuses on first navigation', async () => {
    // A fresh category tree in the shared query is reused, not reread.
    const queryClient = freshClient()
    queryClient.setQueryData(['root', 'category-tree'], { kind: 'disabled' })

    const result = await beforeLoad({
      context: { queryClient },
      location: { search: {} },
    })

    expect(result).toEqual({
      level: 'public',
      serviceStatuses: [],
      categoryTree: { kind: 'disabled' },
    })
    expect(previewMocks.resolveViewLevel).toHaveBeenCalledTimes(1)
    expect(statusMocks.getServiceStatuses).toHaveBeenCalledTimes(1)
  })

  it('serves later navigations from the query cache — no repeat server calls', async () => {
    const queryClient = freshClient()
    const arg = { context: { queryClient }, location: { search: {} } }

    await beforeLoad(arg)
    await beforeLoad(arg)
    await beforeLoad(arg)

    // This is the fix for #2307: three navigations, one resolution each.
    expect(previewMocks.resolveViewLevel).toHaveBeenCalledTimes(1)
    expect(statusMocks.getServiceStatuses).toHaveBeenCalledTimes(1)
  })

  it('caps the view-level cache at the grant cookie lifetime, not Infinity', async () => {
    // A finite staleTime is what forces a re-resolve once the 4h grant cookie
    // has expired, so an expired preview grant can't linger in a long-open
    // tab. Assert the value directly — a regression to `Infinity` fails here.
    const queryClient = freshClient()
    const spy = vi.spyOn(queryClient, 'fetchQuery')

    await beforeLoad({ context: { queryClient }, location: { search: {} } })

    const viewLevelCall = spy.mock.calls.find(
      ([opts]) =>
        JSON.stringify((opts as { queryKey: unknown }).queryKey) ===
        JSON.stringify(['root', 'view-level']),
    )
    const staleTime = (viewLevelCall?.[0] as { staleTime?: number } | undefined)
      ?.staleTime
    expect(staleTime).toBe(4 * 60 * 60 * 1000)
    expect(staleTime).not.toBe(Infinity)
  })

  it('bypasses the cache when a preview token is present', async () => {
    const queryClient = freshClient()

    // Warm the cache with an ordinary navigation.
    await beforeLoad({ context: { queryClient }, location: { search: {} } })
    expect(previewMocks.resolveViewLevel).toHaveBeenCalledTimes(1)

    // A token navigation must resolve fresh (to run cookie/redirect effects),
    // not be served from the warm cache.
    await beforeLoad({
      context: { queryClient },
      location: { search: { preview: 'secret' } },
    })
    expect(previewMocks.resolveViewLevel).toHaveBeenCalledTimes(2)
  })

  it('redirects when a token resolution returns a redirect target', async () => {
    previewMocks.resolveViewLevel.mockResolvedValueOnce({
      level: 'preview',
      redirectTo: '/business-trade',
    })

    const thrown = await beforeLoad({
      context: { queryClient: freshClient() },
      location: { search: { preview: 'secret' } },
    }).then(
      () => undefined,
      (e) => e as Record<string, unknown>,
    )
    // TanStack's `redirect()` throws a redirect object carrying the target.
    expect(thrown).toBeDefined()
    expect(JSON.stringify(thrown)).toContain('/business-trade')
  })

  // #3858: the redirect ends the request, and the SSR integration then clears
  // the request's QueryClient. A query still in flight at that point is
  // cancelled, and nothing handles its CancelledError (before #3860's guard,
  // that exited the server process).
  it('leaves no query in flight when it redirects', async () => {
    previewMocks.resolveViewLevel.mockResolvedValueOnce({
      level: 'preview',
      redirectTo: '/business-trade',
    })
    const queryClient = freshClient()

    await beforeLoad({
      context: { queryClient },
      location: { search: { preview: 'secret' } },
    }).catch(() => undefined)

    expect(queryClient.isFetching()).toBe(0)
    expect(
      queryClient.getQueryCache().find({ queryKey: ['root', 'category-tree'] }),
    ).toBeUndefined()
  })

  // #3860: a sibling read that rejects ends the request the same way, so the
  // tree read must have settled before the rejection reaches the router.
  it.each([
    ['an ordinary', {}],
    ['a token', { preview: 'secret' }],
  ])(
    'leaves no query in flight when a sibling read rejects on %s navigation',
    async (_, search) => {
      let openGate = () => {}
      treeMocks.treeGate = new Promise((resolve) => {
        openGate = resolve
      })
      statusMocks.getServiceStatuses.mockRejectedValueOnce(new Error('down'))
      const queryClient = freshClient()

      let settled: Error | undefined
      const done = beforeLoad({
        context: { queryClient },
        location: { search },
      }).catch((e: Error) => {
        settled = e
        // What the request does next: end, and clear its QueryClient.
        expect(queryClient.isFetching()).toBe(0)
      })
      await vi.waitFor(() =>
        expect(statusMocks.getServiceStatuses).toHaveBeenCalled(),
      )

      openGate()
      await done

      expect(settled?.message).toBe('down')
    },
  )

  it('refreshes expired statuses hydrated from the server before navigation', async () => {
    const serverClient = freshClient()
    serverClient.setQueryData(
      ['root', 'service-statuses'],
      [['pharmacy', 'enabled']],
      {
        updatedAt: Date.now() - 61_000,
      },
    )
    const queryClient = freshClient()
    hydrate(queryClient, dehydrate(serverClient))
    statusMocks.getServiceStatuses.mockResolvedValueOnce([
      ['pharmacy', 'disabled'],
    ])

    const result = await beforeLoad({
      context: { queryClient },
      location: { search: {} },
    })
    expect(result.serviceStatuses).toEqual([['pharmacy', 'disabled']])
    expect(statusMocks.getServiceStatuses).toHaveBeenCalledTimes(1)
    serverClient.clear()
    queryClient.clear()
  })
})

describe('root head Umami script', () => {
  // #3502: with auto-track on (or auto-pageview off instead), Umami's own click
  // handler cancels each data-umami-event link click and reloads the page, so
  // TanStack <Link> stops navigating in place. Clicks go through
  // installClickListener instead.
  it('keeps Umami auto-track off', () => {
    const umami = head({ matches: [] }).scripts?.find(
      (s) => 'data-website-id' in s,
    )
    expect(umami).toMatchObject({
      'data-website-id': 'test-website-id',
      'data-auto-track': 'false',
    })
    expect(umami).not.toHaveProperty('data-auto-pageview')
  })

  // #3503: the query string can hold water alert tokens and search text.
  it('keeps query strings out of the URLs Umami records', () => {
    const umami = head({ matches: [] }).scripts?.find(
      (s) => 'data-website-id' in s,
    )
    expect(umami).toMatchObject({ 'data-exclude-search': 'true' })
  })
})
