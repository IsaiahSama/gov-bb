import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { CATEGORY_BY_SLUG, getSubcategory } from '../content/categories'
import { findPage } from '../content/registry'
// Type-only, so it erases at runtime and the route loads after the mocks.
import type * as ContentRouteModule from './$'

/**
 * `<meta name="description">` on category listings and `/start` steps
 * (#3995): Lighthouse's SEO audit fails a page without one. The api_v2
 * `/start` fallback is in -api-v2-head.test.ts.
 */

// The birth certificate `/start` step 404s unless its form is available.
vi.mock('../lib/available-forms', () => ({
  getAvailableForms: async () => ['get-birth-certificate'],
  getMaintenanceForms: async () => [],
  getClosedForms: async () => [],
}))

type Head = { meta?: Array<Record<string, string>> }

let Route: typeof ContentRouteModule.Route

beforeAll(async () => {
  ;({ Route } = await import('./$'))
}, 60_000)

beforeEach(() => {
  // Static mode: no api_v2 page read.
  vi.stubEnv('VITE_API_V2_URL', '')
})

afterEach(() => {
  vi.unstubAllEnvs()
})

// SAFETY: `$`'s head reads only `loaderData`.
const headOf = (loaderData: unknown) =>
  (Route.options.head as (a: { loaderData: unknown }) => Head)({ loaderData })

const metaDescription = (head: Head) =>
  head.meta?.find((m) => m.name === 'description')?.content

describe('category listings', () => {
  const category = CATEGORY_BY_SLUG['youth-and-community']
  const subcategory = getSubcategory(
    'youth-and-community',
    'youth-development-leadership',
  )

  it('a static category listing has a meta description', () => {
    expect(category.description).toBeTruthy()
    const head = headOf({ kind: 'category', category, items: [] })
    expect(metaDescription(head)).toBe(category.description)
  })

  it('a static subcategory listing has a meta description', () => {
    expect(subcategory?.description).toBeTruthy()
    const head = headOf({
      kind: 'subcategory',
      category,
      subcategory,
      items: [],
    })
    expect(metaDescription(head)).toBe(subcategory?.description)
  })

  it('an api_v2 category listing has a meta description', () => {
    const ref = {
      slug: 'family-birth-relationships',
      url: '/family-birth-relationships',
      title: 'Family, birth and relationships',
      description: 'Births, marriages and deaths',
    }
    const head = headOf({
      kind: 'api-category',
      listing: { category: ref, parent: null, subcategories: [], pages: [] },
      breadcrumbs: [],
    })
    expect(metaDescription(head)).toBe('Births, marriages and deaths')
  })

  it('a listing with no description has no empty meta description', () => {
    const ref = { slug: 'x', url: '/x', title: 'X', description: null }
    const head = headOf({
      kind: 'api-category',
      listing: { category: ref, parent: null, subcategories: [], pages: [] },
      breadcrumbs: [],
    })
    expect(metaDescription(head)).toBeUndefined()
  })
})

describe('a static /start step', () => {
  it('with no description of its own uses its service page description', async () => {
    const start = findPage(
      'family-birth-relationships/get-birth-certificate/start',
    )
    const service = findPage('family-birth-relationships/get-birth-certificate')
    expect(start?.frontmatter.description).toBeUndefined()
    expect(service?.frontmatter.description).toBeTruthy()

    // SAFETY: `$`'s loader reads only `params._splat` and `context.{level,
    // serviceStatuses, categoryTree}`.
    const loaderData = await (Route.options.loader as (a: unknown) => unknown)({
      params: { _splat: start?.url },
      context: {
        level: 'public',
        serviceStatuses: [],
        categoryTree: { kind: 'disabled' },
      },
    })
    const head = headOf(loaderData)
    expect(metaDescription(head)).toBe(service?.frontmatter.description)
    expect(head.meta).toContainEqual({
      property: 'og:description',
      content: service?.frontmatter.description,
    })
  })
})
