import { useEffect, useRef } from 'react'
import {
  HeadContent,
  Outlet,
  Scripts,
  createRootRouteWithContext,
  redirect,
} from '@tanstack/react-router'
import { SkipLink } from '@govtech-bb/react'
import { SiteFooter } from '../components/SiteFooter'
import { BreadcrumbRegion } from '../components/BreadcrumbRegion'
import Header from '../components/Header'
import { CATEGORY_BY_SLUG, isCategoryVisible } from '../content/registry'
import { ErrorPage } from '../components/ErrorPage'
import { trackEvent, UMAMI_SCRIPT_ATTRIBUTES } from '../lib/analytics'
import { categoryTreeQuery } from '../lib/api-v2-categories'
import { COOKIE_MAX_AGE_SECONDS, resolveViewLevel } from '../lib/preview'
import {
  deriveVisibilityOverlay,
  getServiceStatuses,
} from '../lib/service-status'
import { SITE_URL } from '../lib/site-url'
import { buildOrganizationLd, buildWebSiteLd } from '../lib/structured-data'

import appCss from '../styles.css?url'

import type { QueryClient } from '@tanstack/react-query'

interface MyRouterContext {
  queryClient: QueryClient
}

// Query keys + freshness for the root context values resolved in `beforeLoad`.
// Kept module-level so the keys are defined once and can't drift.
const ROOT_VIEW_LEVEL_QUERY_KEY = ['root', 'view-level'] as const
const ROOT_SERVICE_STATUSES_QUERY_KEY = ['root', 'service-statuses'] as const
/** 60s, matching the server-side cache in `service-status.ts`. */
const ROOT_SERVICE_STATUSES_STALE_MS = 60_000
// Cap the view-level cache at the grant cookie's own lifetime (derived from
// preview.ts, not hardcoded, so the two can't drift). Without a cap, a reviewer
// who leaves a tab open past the 4h cookie expiry would keep seeing
// preview content client-side after the grant has lapsed server-side.
const ROOT_VIEW_LEVEL_STALE_MS = COOKIE_MAX_AGE_SECONDS * 1000

/**
 * `Promise.all`, but it rejects only once every read has settled. A rejection
 * ends the request, the SSR integration then clears its QueryClient, and a read
 * still in flight is cancelled with a CancelledError that nothing handles
 * (before #3860's guard, that exited the server process, #3858).
 */
async function allSettledOrThrow<T extends readonly unknown[]>(reads: {
  [K in keyof T]: Promise<T[K]>
}): Promise<T> {
  const results = await Promise.allSettled(reads)
  const failed = results.find((result) => result.status === 'rejected')
  if (failed) throw failed.reason
  return results.map(
    (result) => (result as PromiseFulfilledResult<unknown>).value,
  ) as unknown as T
}

// Umami analytics. The website id is a `VITE_`-prefixed var, so Vite inlines it
// at build time from the build-container env (`import.meta.env`) — no runtime
// env needed, which is what makes it work on Amplify (the SSR compute never
// sees Console env vars; see vite.config.ts for the server-only PREVIEW_SECRET
// equivalent). The id is public — it ships in the rendered <script> tag — so it
// must NOT be read via the server-only runtime config the way PREVIEW_SECRET is.
// When the id is unset the script is omitted entirely, so no events are sent.
const UMAMI_WEBSITE_ID = import.meta.env.VITE_UMAMI_WEBSITE_ID as
  | string
  | undefined
const UMAMI_SRC =
  (import.meta.env.VITE_UMAMI_SRC as string | undefined) ??
  'https://cloud.umami.is/script.js'

export const Route = createRootRouteWithContext<MyRouterContext>()({
  // Resolve the viewer's content level and the runtime service statuses and
  // expose them on the router context so every child loader/component can gate
  // on them. `serviceStatuses` is a plain `[slug, status]` array
  // (seroval-serialisable); consumers derive the visibility overlay /
  // form-disabled set from it (see `service-status.ts`).
  //
  // Both values come from a `createServerFn`. The router re-runs the root
  // match's `beforeLoad` on every navigation, so calling them directly each
  // time costs a per-navigation server round-trip (#2307). Instead we resolve
  // them through the router's TanStack Query client: `ensureQueryData` fetches
  // once, the SSR result is dehydrated into the document and hydrated on the
  // client (`setupRouterSsrQueryIntegration` in router.tsx), and subsequent
  // navigations read the cached value with no round-trip — including the first
  // client navigation, which reads the hydrated value rather than refetching.
  //
  // Isolation: the QueryClient is created per `getRouter()` call — one per
  // request on the server, one per session on the client — so a viewer's
  // `preview` grant is never shared across requests. The view-level
  // cache is capped at the grant cookie's lifetime (see below) rather than held
  // forever, so an expired grant can't linger in a long-open tab.
  //
  // A `?preview=` token bypasses the cache entirely: the grant is
  // changing, so it must resolve fresh and run its cookie + redirect
  // side-effects, and must never be cached under the shared query key.
  beforeLoad: async ({ context, location }) => {
    const search = location.search as Record<string, unknown>
    const { queryClient } = context
    // The category tree (api_v2 mode) is read on the server with the visitor's
    // own grant cookie (#3940), so even a token navigation reads it through
    // this client's query. It never rejects: an
    // outage is a value the routes that list categories show, and every other
    // route ignores. Each branch starts it only once it knows it won't
    // redirect (#3858): a redirect ends the request, the SSR integration then
    // clears this QueryClient, and a read still in flight is cancelled with a
    // CancelledError that nothing handles (before #3860's guard, that exited
    // the server process).
    const categoryTree = () => queryClient.fetchQuery(categoryTreeQuery())

    if (search.preview !== undefined) {
      const { level, redirectTo } = await resolveViewLevel()
      if (redirectTo) throw redirect({ href: redirectTo })
      const [serviceStatuses, tree] = await allSettledOrThrow([
        getServiceStatuses(),
        categoryTree(),
      ])

      return { level, serviceStatuses, categoryTree: tree }
    }

    const [level, serviceStatuses, tree] = await allSettledOrThrow([
      // The grant only changes via a token (handled above, with a full
      // redirect), so within a document it's effectively fixed — but it's capped
      // at the cookie's lifetime so an expired grant can't linger in a tab left
      // open past 4h.
      queryClient.fetchQuery({
        queryKey: ROOT_VIEW_LEVEL_QUERY_KEY,
        queryFn: async () => (await resolveViewLevel()).level,
        staleTime: ROOT_VIEW_LEVEL_STALE_MS,
        gcTime: ROOT_VIEW_LEVEL_STALE_MS,
      }),
      // Recheck expired statuses before gating the next navigation. Parked
      // pages do not poll; a reload also resolves the latest cached status.
      queryClient.fetchQuery({
        queryKey: ROOT_SERVICE_STATUSES_QUERY_KEY,
        queryFn: getServiceStatuses,
        staleTime: ROOT_SERVICE_STATUSES_STALE_MS,
        gcTime: ROOT_SERVICE_STATUSES_STALE_MS,
      }),
      categoryTree(),
    ])

    return { level, serviceStatuses, categoryTree: tree }
  },
  head: ({ matches }) => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      // Every 404 renders the root's NotFoundPage, and a route that isn't
      // found sets no title of its own, so without this it would announce
      // itself with the homepage's title (#4020). When the root is the
      // not-found boundary, as it is here, the router marks it `_notFound`
      // and leaves its status 'success'; a deeper boundary gets 'notFound'.
      {
        title: matches.some(
          (match) => match._notFound || match.status === 'notFound',
        )
          ? 'Page not found | Government of Barbados'
          : 'Government Services | Government of Barbados',
      },
      { name: 'theme-color', content: '#000000' },
      // Open Graph / Twitter defaults. Per-page routes override the title,
      // description and url (via `pageHead`); these site-wide values aren't
      // worth repeating per page.
      { property: 'og:site_name', content: 'Government of Barbados' },
      { property: 'og:locale', content: 'en_BB' },
      { property: 'og:type', content: 'website' },
      { property: 'og:image', content: `${SITE_URL}/og-image.png` },
      { name: 'twitter:card', content: 'summary_large_image' },
      { name: 'twitter:image', content: `${SITE_URL}/og-image.png` },
    ],
    links: [
      { rel: 'stylesheet', href: appCss },
      { rel: 'manifest', href: '/manifest.json' },
      { rel: 'icon', href: '/favicon.ico', sizes: '16x16 32x32 48x48' },
      {
        rel: 'icon',
        type: 'image/svg+xml',
        sizes: 'any',
        href: '/favicon.svg',
      },
      {
        rel: 'icon',
        type: 'image/png',
        sizes: '192x192',
        href: '/icon-192.png',
      },
      {
        rel: 'icon',
        type: 'image/png',
        sizes: '512x512',
        href: '/icon-512.png',
      },
      {
        rel: 'apple-touch-icon',
        sizes: '180x180',
        href: '/apple-touch-icon.png',
      },
    ],
    scripts: [
      // Site-wide structured data — present on every page (#1643).
      {
        type: 'application/ld+json',
        children: JSON.stringify(buildOrganizationLd()),
      },
      {
        type: 'application/ld+json',
        children: JSON.stringify(buildWebSiteLd()),
      },
      ...(UMAMI_WEBSITE_ID
        ? [
            {
              src: UMAMI_SRC,
              defer: true,
              'data-website-id': UMAMI_WEBSITE_ID,
              ...UMAMI_SCRIPT_ATTRIBUTES,
            },
          ]
        : []),
    ],
  }),
  notFoundComponent: NotFoundPage,
  errorComponent: ServerErrorPage,
  component: RootLayout,
  shellComponent: RootDocument,
})

function RootDocument({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body className="govbb-page print:block print:min-h-0">
        {children}
        <Scripts />
      </body>
    </html>
  )
}

function NotFoundPage() {
  // Once per view: the ref survives StrictMode's second effect run. The event
  // data holds the app only, never the path: it can hold text the visitor
  // typed (#3513).
  const tracked = useRef(false)
  useEffect(() => {
    if (tracked.current) return
    tracked.current = true
    trackEvent('page-not-found', { app: 'landing' })
  }, [])

  return (
    <ErrorPage
      title="We couldn't find that page"
      intro="The page you're looking for may have been moved, removed, or the address may have been typed incorrectly."
      suggestions={[
        'Check the web address for typos',
        'Return to the homepage',
        'Browse our services directory',
      ]}
      secondary={{ label: 'Browse our services directory', href: '/services' }}
      primary={{ label: 'Return to homepage', href: '/' }}
    />
  )
}

function ServerErrorPage() {
  return (
    <ErrorPage
      title="Something went wrong on our end"
      intro={
        <>
          We're experiencing a technical problem. This isn't your fault. Our
          team has been notified and is working to fix it.
        </>
      }
      suggestions={[
        'Refresh the page and try again',
        'Return to the homepage',
        'Try again in a few minutes',
        'Contact us if the problem continues',
      ]}
      secondary={{ label: 'Contact us', href: '/feedback' }}
      primary={{ label: 'Return to homepage', href: '/' }}
    />
  )
}

function RootLayout() {
  const { level, serviceStatuses, categoryTree } = Route.useRouteContext()
  // api_v2 mode (ADR 0132): listed only when the viewer's tree lists it. An
  // unreadable tree hides it too, never falling back to the static category.
  const showAboutBarbados =
    categoryTree.kind === 'disabled'
      ? isCategoryVisible(
          CATEGORY_BY_SLUG['about-barbados'],
          level,
          deriveVisibilityOverlay(serviceStatuses),
        )
      : categoryTree.kind === 'found' &&
        categoryTree.categories.some(
          (category) => category.url === '/about-barbados',
        )

  return (
    <>
      <SkipLink href="#main-content" />
      <div className="print:hidden">
        <Header showAboutBarbados={showAboutBarbados} />
      </div>
      <BreadcrumbRegion>
        <main id="main-content" tabIndex={-1}>
          <Outlet />
        </main>
      </BreadcrumbRegion>
      <SiteFooter onNavigate={trackEvent} />
    </>
  )
}
