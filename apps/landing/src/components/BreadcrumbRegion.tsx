import type { ReactNode } from 'react'
import { useMatches } from '@tanstack/react-router'
import { Breadcrumbs } from './Breadcrumbs'

type BreadcrumbMode = 'location'

declare module '@tanstack/react-router' {
  interface StaticDataRouteOption {
    breadcrumbMode?: BreadcrumbMode
  }
}

/**
 * Keeps breadcrumb navigation between the site header and main landmark, for
 * routes that declare a breadcrumb trail.
 */
export function BreadcrumbRegion({ children }: { children: ReactNode }) {
  const mode = useMatches({
    select: (matches) => {
      for (let index = matches.length - 1; index >= 0; index -= 1) {
        const match = matches[index]
        if (match?.status === 'success' && match.staticData.breadcrumbMode) {
          return match.staticData.breadcrumbMode
        }
      }
      return undefined
    },
  })

  // The root's category tree (ADR 0132), read once per QueryClient; absent
  // only outside the app's root route, where the static taxonomy applies.
  const categoryTree = useMatches({
    select: (matches) => matches[0]?.context.categoryTree,
  })

  // An api_v2 page's own trail, when the deepest loaded route carries one.
  const trail = useMatches({
    select: (matches) => {
      const match = matches.at(-1)

      if (mode !== 'location' || match?.routeId !== '/$') return undefined

      const data = match.loaderData

      return data?.kind === 'page' || data?.kind === 'api-category'
        ? data.breadcrumbs
        : undefined
    },
  })

  return (
    <>
      {mode === 'location' ? (
        <div className="govbb-width-container pt-4 print:hidden lg:pt-6">
          <Breadcrumbs categoryTree={categoryTree} trail={trail} />
        </div>
      ) : null}
      {children}
    </>
  )
}
