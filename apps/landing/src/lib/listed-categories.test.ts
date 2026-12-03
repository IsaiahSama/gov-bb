import { describe, expect, it } from 'vitest'
import { listedCategories } from './listed-categories'

describe('listedCategories', () => {
  it('lists the static taxonomy the viewer can browse when api_v2 is off', () => {
    const hrefs = listedCategories({ kind: 'disabled' }, 'public')?.map(
      (category) => category.href,
    )
    expect(hrefs).toContain('/work-employment')
    // Its only service is preview, so the public never sees it.
    expect(hrefs).not.toContain('/pensions-and-gratuities')
  })

  it("lists api_v2's categories at their own address when it serves them", () => {
    const categories = listedCategories(
      {
        kind: 'found',
        categories: [
          {
            slug: 'jobs',
            url: '/jobs',
            title: 'Jobs',
            description: null,
            subcategories: [],
          },
        ],
      },
      'public',
    )
    expect(categories).toEqual([
      { href: '/jobs', title: 'Jobs', description: null },
    ])
  })

  it("is null when api_v2 can't say, rather than the static list", () => {
    expect(listedCategories({ kind: 'unavailable' }, 'public')).toBeNull()
    expect(listedCategories({ kind: 'malformed' }, 'public')).toBeNull()
  })
})
