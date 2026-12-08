import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router'
import {
  createRequestHandler,
  defaultStreamHandler,
} from '@tanstack/react-router/ssr/server'
import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'
import { findPage } from '../content/registry'
import { search } from '../lib/search'
import { collectSitemapEntries } from '../lib/sitemap'
import { routeTree } from '../routeTree.gen'
import { Route } from './whats-changing'

// The What's changing page was removed and its address sent to the homepage
// (#4017, Kelly, 3 Dec 2026).
describe('/whats-changing (#4017)', () => {
  // The response the server sends, through this route's own beforeLoad. The
  // root sets a cache header, as landing's does, so no-store must win over it.
  const respond = () => {
    const root = createRootRoute({
      headers: () => ({ 'Cache-Control': 'public, max-age=3600' }),
    })
    const route = createRoute({
      getParentRoute: () => root,
      path: 'whats-changing',
      beforeLoad: Route.options.beforeLoad as () => void,
    })
    return createRequestHandler({
      request: new Request('http://localhost/whats-changing'),
      createRouter: () =>
        createRouter({ routeTree: root.addChildren([route]) }),
    })(defaultStreamHandler)
  }

  it('redirects permanently to the homepage', async () => {
    const response = await respond()
    try {
      expect(response.status).toBe(301)
      expect(response.headers.get('Location')).toBe('/')
    } finally {
      await response.body?.cancel()
    }
  })

  // As api_v2's redirects do ($.tsx): a cached permanent redirect would keep
  // sending visitors to the homepage if the address is ever used again.
  it('tells browsers not to cache the redirect', async () => {
    const response = await respond()
    try {
      expect(response.headers.get('Cache-Control')).toBe('no-store')
    } finally {
      await response.body?.cancel()
    }
  })

  // The catch-all is where api_v2 and the markdown are read, so a page left
  // at this address in either must never be served instead of the redirect.
  it('is matched before the catch-all route', () => {
    const router = createRouter({
      routeTree,
      context: { queryClient: new QueryClient() },
      history: createMemoryHistory({ initialEntries: ['/'] }),
    })
    const deepest = (path: string) => router.matchRoutes(path).at(-1)?.routeId

    expect(deepest('/whats-changing')).toBe('/whats-changing')
    expect(deepest('/terms-conditions')).toBe('/$')
  })

  // The static site (prod, until its api_v2 cutover) builds its sitemap and
  // search from the markdown, so neither may offer the removed page.
  it('is no longer a page, in the sitemap or in search', () => {
    expect(findPage('whats-changing')).toBeUndefined()
    expect(collectSitemapEntries().map(({ path }) => path)).not.toContain(
      '/whats-changing',
    )
    expect(search("what's changing").map(({ href }) => href)).not.toContain(
      '/whats-changing',
    )
  })
})
