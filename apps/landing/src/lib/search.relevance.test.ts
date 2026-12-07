import { describe, expect, it } from 'vitest'
import estate from '@api-v2-seed/estate.json'
import { analyzeContentMarkdown } from '@govtech-bb/govbbmarkd'
import {
  evaluateSearchRelevance,
  SEARCH_RELEVANCE_CASES,
} from './search-relevance'
import { search } from './search'
import { sitePath } from './breadcrumb-trail'
import { listedCategories } from './listed-categories'
import type { ApiV2SearchDocument } from './api-v2-site'

/** One page of api_v2's seed (`SeedPage` in apps/api_v2/src/seed-data/index.ts). */
interface SeedPage {
  url: string
  parent: string | null
  visibility: string
  title: string
  description: string | null
  form_id: string | null
  body_markdown: string
  frontmatter: { keywords?: string[]; service_type?: string }
}

const PAGES: SeedPage[] = estate.pages
const BY_URL = new Map(PAGES.map((page) => [page.url, page]))

/**
 * What api_v2's `GET /search/documents` serves this viewer once seeded
 * (`searchDocuments` in apps/api_v2/src/adapters/postgres-pages.ts): the
 * pages it can see (only if it can see their parent pages too), except
 * `start` steps. api_v2 has two viewers: the public, and a reviewer with the
 * preview token.
 */
function searchDocuments(viewer: 'public' | 'preview'): ApiV2SearchDocument[] {
  const levels = viewer === 'public' ? ['public'] : ['public', 'preview']
  const visible = (page: SeedPage): boolean =>
    levels.includes(page.visibility) &&
    (page.parent === null || visible(BY_URL.get(page.parent)!))

  return PAGES.filter(
    (page) =>
      visible(page) && !(page.parent !== null && page.url.endsWith('/start')),
  ).map((page) => ({
    url: page.url,
    title: page.title,
    description: page.description,
    // `isDigital` in apps/api_v2/src/modules/navigation.ts.
    digital:
      page.form_id !== null || page.frontmatter.service_type === 'digital',
    keywords: page.frontmatter.keywords ?? [],
    // `chunkMarkdown` in apps/api_v2/src/modules/search-text.ts.
    chunks: analyzeContentMarkdown(page.body_markdown, {
      frontmatter: false,
    }).sections.map((section) => ({
      heading: section.heading?.text ?? null,
      body: section.text,
    })),
  }))
}

// Built once per viewer, so search's index is rebuilt only when the viewer changes.
const DOCUMENTS = {
  public: searchDocuments('public'),
  preview: searchDocuments('preview'),
}

// Search as the results page does when api_v2 is set: with the documents
// api_v2 serves the viewer, and the categories the site lists at the
// viewer's level (#3965), so every case also proves categories don't intrude.
// Hits on a page api_v2 doesn't serve come from the static index, which
// #3220 deletes; the suite must not count them.
const notServed: string[] = []
const report = evaluateSearchRelevance(
  SEARCH_RELEVANCE_CASES,
  (query, viewer = 'public') => {
    const documents = viewer === 'public' ? DOCUMENTS.public : DOCUMENTS.preview
    const served = new Set(documents.map((document) => sitePath(document.url)))
    const hits = search(
      query,
      viewer,
      undefined,
      documents,
      listedCategories({ kind: 'disabled' }, viewer) ?? [],
    )
    for (const hit of hits)
      if (hit.kind === 'service' && !served.has(hit.href))
        notServed.push(`${query}: ${hit.href}`)
    return hits
  },
)

describe('search relevance dataset', () => {
  for (const outcome of report.outcomes) {
    it(`${outcome.testCase.kind}: ${outcome.testCase.name}`, () => {
      if (outcome.testCase.kind === 'negative') {
        expect(outcome.hrefs).toEqual([])
        return
      }

      expect(
        outcome.expectedRank,
        `${outcome.testCase.query}\n${outcome.hrefs.join('\n')}`,
      ).toBeLessThanOrEqual(outcome.testCase.expectedWithin)
    })
  }

  it('finds only pages api_v2 serves', () => {
    expect(notServed).toEqual([])
  })

  it('meets the search quality gates', () => {
    console.table(report.metrics)

    expect(report.metrics.expectedAtRank1).toBeGreaterThanOrEqual(85)
    expect(report.metrics.expectedInTop3).toBe(100)
    expect(report.metrics.expectedInTop5).toBe(100)
    expect(report.metrics.negativeQuerySuccessRate).toBe(100)
    expect(report.metrics.incorrectResultRate).toBe(0)
  })
})
