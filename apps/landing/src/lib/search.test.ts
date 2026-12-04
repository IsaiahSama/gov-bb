import { describe, expect, it, vi } from 'vitest'
import { analyzeContentMarkdown } from '@govtech-bb/govbbmarkd'
import type * as markd from '@govtech-bb/govbbmarkd'
import { FrontmatterSchema } from './frontmatter'
import type { ViewLevel } from './frontmatter'
import { normalizeSearchQuery, search, suggest } from './search'
import { PAGES } from '../content/registry'
import type { ApiV2SearchDocument } from './api-v2-site'
import { listedCategories } from './listed-categories'

vi.mock('@govtech-bb/govbbmarkd', async (importOriginal) => {
  const actual = await importOriginal<typeof markd>()
  return {
    ...actual,
    analyzeContentMarkdown: vi.fn(actual.analyzeContentMarkdown),
  }
})

describe('search metadata', () => {
  it('trims aliases and rejects blank entries', () => {
    expect(FrontmatterSchema.parse({ keywords: ['  NIS  '] }).keywords).toEqual(
      ['NIS'],
    )
    expect(FrontmatterSchema.safeParse({ keywords: ['   '] }).success).toBe(
      false,
    )
  })
})

describe('query normalization', () => {
  it('normalizes case, punctuation, apostrophes and repeated whitespace', () => {
    expect(normalizeSearchQuery('  Driver’s   LICENSE!!! ')).toBe(
      'driver licence',
    )
  })

  it('normalizes only reviewed American spellings and word forms', () => {
    expect(
      normalizeSearchQuery('prescription COLORS and home care programs'),
    ).toBe('prescription colours home care programmes')
  })

  it('removes question scaffolding and returns an empty query when none remains', () => {
    expect(normalizeSearchQuery('where can I get a government service')).toBe(
      '',
    )
  })

  it('treats "services" as scaffolding, as it does "service"', () => {
    expect(normalizeSearchQuery('education services')).toBe('education')
    expect(normalizeSearchQuery('government services')).toBe('')
  })
})

describe('full search', () => {
  it('prefers an exact title phrase', () => {
    expect(search('death certificate')[0]?.href).toBe(
      '/family-birth-relationships/get-death-certificate',
    )
  })

  it('uses a controlled fallback for extra natural-language terms', () => {
    expect(
      search('I lost my death certificate and need another copy')[0]?.href,
    ).toBe('/family-birth-relationships/get-death-certificate')
  })

  it('does not relax to a result with only one matching term', () => {
    expect(search('renew passport', 'preview')).toEqual([])
    expect(search('fishing licence', 'preview')).toEqual([])
  })

  it('rejects a single incidental description match', () => {
    expect(search('BRA', 'preview')).toEqual([])
  })

  it('allows explicit service aliases', () => {
    expect(search('redundancy pay')[0]?.href).toBe(
      '/money-financial-support/calculate-severance-pay',
    )
  })

  it('does not let body content establish relevance', () => {
    expect(search('photocopies', 'preview')).toEqual([])
    expect(search('passport', 'preview')).toEqual([])
  })

  it('still uses a multi-term description match', () => {
    expect(search('mail redirection').map((hit) => hit.href)).toContain(
      '/travel-id-citizenship/post-office-redirection-individual',
    )
  })

  it('supports safe final-word prefixes and one-edit misspellings', () => {
    expect(search('birth certif')[0]?.href).toBe(
      '/family-birth-relationships/get-birth-certificate',
    )
    expect(search('birth certficate')[0]?.href).toBe(
      '/family-birth-relationships/get-birth-certificate',
    )
  })

  it('does not fuzzy-match or prefix-match very short terms', () => {
    expect(search('ce')).toEqual([])
  })

  it('keeps step pages out of results', () => {
    expect(
      search('death certificate').some((hit) => hit.href.endsWith('/start')),
    ).toBe(false)
  })

  it('includes application-level service metadata', () => {
    expect(search('birth certificate')[0]?.digital).toBe(true)
    expect(search('prescription colours', 'preview')[0]?.digital).toBe(false)
  })

  it('preserves frontmatter and overlay visibility', () => {
    expect(search('temporary teacher')).toEqual([])
    expect(search('temporary teacher', 'preview').length).toBeGreaterThan(0)
    expect(search('prescription colours')[0]?.href).toBe(
      '/health-and-emergency-services/prescription-colours',
    )

    const overlay = new Map<string, ViewLevel>([
      ['get-death-certificate', 'preview'],
    ])
    expect(search('death certificate', 'public', overlay)).toEqual([])
    expect(search('death certificate', 'preview', overlay)[0]?.href).toBe(
      '/family-birth-relationships/get-death-certificate',
    )
  })
})

describe('autocomplete', () => {
  it('waits for three trimmed characters', () => {
    expect(suggest(' ab ')).toEqual([])
  })

  it('matches a literal official-title prefix made only from stop words', () => {
    const results = suggest('Get a')

    expect(results.length).toBeGreaterThan(0)
    expect(results.every((result) => result.title.startsWith('Get a'))).toBe(
      true,
    )
  })

  it('matches title-word prefixes and genuine misspellings', () => {
    const certificateSuggestions = suggest('certif')
    expect(certificateSuggestions.length).toBeGreaterThan(0)
    expect(
      certificateSuggestions.every((hit) =>
        hit.title.toLowerCase().includes('certificate'),
      ),
    ).toBe(true)
    expect(suggest('birth certif')[0]?.href).toBe(
      '/family-birth-relationships/get-birth-certificate',
    )
    expect(suggest('birth certficate')[0]?.href).toBe(
      '/family-birth-relationships/get-birth-certificate',
    )
  })

  it('uses aliases and visibility without description or body matches', () => {
    expect(suggest('open chemist')[0]?.href).toBe(
      '/health-and-emergency-services/find-an-open-pharmacy',
    )
    expect(suggest('BRA', 'preview')).toEqual([])
    expect(suggest('photocopies', 'preview')).toEqual([])
  })

  it('does not use the relaxed full-search fallback', () => {
    expect(suggest('lost death certificate another copy', 'preview')).toEqual(
      [],
    )
  })

  it('returns at most five services', () => {
    expect(suggest('apply')).toHaveLength(5)
  })

  it('does not suggest a missing service from a partial word', () => {
    expect(suggest('passp', 'preview')).toEqual([])
  })
})

describe('api_v2 search documents', () => {
  const onlyInApiV2: ApiV2SearchDocument = {
    url: '/work-employment/register-a-zebra-crossing-guard',
    title: 'Register a zebra crossing guard',
    description: 'Sign up to guard a crossing.',
    digital: true,
    keywords: ['lollipop'],
    chunks: [{ heading: 'Who can apply', body: 'Anyone patient.' }],
  }

  it.each(['/\\outside.test/page', '/\t/outside.test/page'])(
    'keeps search and suggestions on-site for an unsafe stored URL %j',
    (url) => {
      const extra = [{ ...onlyInApiV2, url }]
      for (const hits of [
        search('zebra crossing guard', 'public', undefined, extra),
        suggest('zebra', 'public', undefined, extra),
      ]) {
        expect(hits[0]?.href).toBe('/')
        expect(new URL(hits[0].href, 'https://site.test').origin).toBe(
          'https://site.test',
        )
      }
    },
  )

  it('finds a page only api_v2 serves', () => {
    const extra = [onlyInApiV2]
    expect(
      search('zebra crossing guard', 'public', undefined, extra)[0],
    ).toEqual({
      id: 'service:work-employment/register-a-zebra-crossing-guard',
      title: 'Register a zebra crossing guard',
      description: 'Sign up to guard a crossing.',
      href: '/work-employment/register-a-zebra-crossing-guard',
      digital: true,
      kind: 'service',
    })
    expect(search('lollipop', 'public', undefined, extra)[0]?.href).toBe(
      onlyInApiV2.url,
    )
    expect(suggest('zebra', 'public', undefined, extra)[0]?.href).toBe(
      onlyInApiV2.url,
    )
    expect(search('zebra crossing guard')).toEqual([])
  })

  it('shows the public an api_v2 page whose static copy is preview-only', () => {
    const teacher = PAGES.find((page) =>
      page.slug.endsWith('temporary-teacher'),
    )
    expect(teacher?.frontmatter.visibility).toBe('preview')
    const extra: ApiV2SearchDocument[] = [
      {
        url: `/${teacher?.url}`,
        title: 'Apply to be a temporary teacher',
        description: null,
        digital: true,
        keywords: [],
        chunks: [],
      },
    ]

    expect(
      search('temporary teacher', 'public', undefined, extra),
    ).toHaveLength(1)
    expect(
      suggest('temporary teacher', 'public', undefined, extra),
    ).toHaveLength(1)
  })

  it('replaces a public static page with its api_v2 copy, once', () => {
    const [staticHit] = search('birth certificate')
    expect(staticHit).toBeDefined()
    const extra: ApiV2SearchDocument[] = [
      {
        // No leading slash: still the same page.
        url: staticHit.href.slice(1),
        title: 'Get a birth certificate from api_v2',
        description: null,
        digital: false,
        keywords: [],
        chunks: [],
      },
    ]

    const hits = search('birth certificate', 'public', undefined, extra)
    expect(hits.filter((hit) => hit.href === staticHit.href)).toEqual([
      expect.objectContaining({ title: 'Get a birth certificate from api_v2' }),
    ])
  })
})

describe('search index', () => {
  it('analyses the static pages once, whatever api_v2 documents come and go', () => {
    search('birth certificate')
    vi.mocked(analyzeContentMarkdown).mockClear()
    const extra: ApiV2SearchDocument[] = [
      {
        url: '/only-in-api-v2',
        title: 'Only in api_v2',
        description: null,
        digital: false,
        keywords: [],
        chunks: [],
      },
    ]

    suggest('birth', 'public', undefined, [])
    suggest('birth', 'public', undefined, extra)
    search('birth certificate', 'public', undefined, [])

    expect(analyzeContentMarkdown).not.toHaveBeenCalled()
  })
})

describe('category results (#3965)', () => {
  const listed = listedCategories({ kind: 'disabled' }, 'public') ?? []
  const find = (query: string, categories = listed) =>
    search(query, 'public', undefined, undefined, categories)
  const categoryHrefs = (query: string, categories = listed) =>
    find(query, categories)
      .filter((hit) => hit.kind === 'category')
      .map((hit) => hit.href)

  it('returns the category page for its name, first', () => {
    const [first] = find('work and employment')
    expect(first).toMatchObject({
      kind: 'category',
      href: '/work-employment',
      title: 'Work and employment',
    })
    expect(find('Travel, ID and citizenship')[0]?.href).toBe(
      '/travel-id-citizenship',
    )
  })

  it("shows the category's description, as the home page does", () => {
    expect(find('work and employment')[0]?.description).toBe(
      'Find a job, develop skills, or manage employment changes',
    )
  })

  it('matches part of a category name and a one-letter typo', () => {
    expect(categoryHrefs('employment')).toEqual(['/work-employment'])
    // One missing letter, the same allowance services get (SEARCH.md).
    expect(categoryHrefs('employmet')).toEqual(['/work-employment'])
  })

  it('needs every query word in the category title', () => {
    expect(categoryHrefs('work permit')).toEqual([])
  })

  it('never matches on a category description', () => {
    // "taxes" is only in Money and financial support's description.
    expect(categoryHrefs('taxes')).toEqual([])
  })

  it('ranks a service before a category when they match equally well', () => {
    const hits = find('birth')
    const service = hits.findIndex((hit) => hit.kind === 'service')
    const category = hits.findIndex(
      (hit) => hit.href === '/family-birth-relationships',
    )
    expect(service).toBe(0)
    expect(category).toBeGreaterThan(service)
  })

  it('offers only the categories the site lists', () => {
    const withoutWork = listed.filter(
      (category) => category.href !== '/work-employment',
    )
    expect(categoryHrefs('work and employment', withoutWork)).toEqual([])
  })

  it('searches services alone when no categories are listed', () => {
    expect(search('work and employment')).toEqual([])
    expect(search('birth')).toEqual(find('birth', []))
  })

  it('keeps a category on-site for an unsafe stored URL', () => {
    const [hit] = find('zebra', [
      { href: '/\\outside.test/page', title: 'Zebra', description: null },
    ])
    expect(hit?.href).toBe('/')
  })
})
