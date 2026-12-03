import MiniSearch from 'minisearch'
import { analyzeContentMarkdown } from '@govtech-bb/govbbmarkd'
import type { SearchOptions, SearchResult } from 'minisearch'
import {
  isDigitalService,
  isSubPage,
  isUrlVisible,
  PAGES,
} from '../content/registry'
import type { ViewLevel } from './frontmatter'
import type { ApiV2SearchDocument } from './api-v2-site'
import { sitePath } from './breadcrumb-trail'
import type { ListedCategory } from './listed-categories'

type SearchKind = 'service' | 'category'

export interface SearchHit {
  id: string
  title: string
  description: string
  href: string
  digital: boolean
  kind: SearchKind
}

interface IndexDoc extends SearchHit {
  body: string
  keywords: string
  /** A registry page, shown per its visibility; api_v2 lists public pages only. */
  gated: boolean
}

const INDEX_FIELDS = ['title', 'keywords', 'description', 'body']
const IDENTITY_FIELDS = ['title', 'keywords', 'description']
const AUTOCOMPLETE_FIELDS = ['title', 'keywords']
const MIN_PREFIX_LENGTH = 3
const MIN_FUZZY_LENGTH = 5
const MIN_SUGGESTION_LENGTH = 3
const MAX_SUGGESTIONS = 5
const TOKEN_SEPARATOR = /[\n\r\p{Z}\p{P}]+/u

// A relaxed result must match exact title/alias terms, not merely description
// or body copy. Keeping these thresholds together makes the no-result policy
// testable and prevents query-specific score cut-offs.
const RELAXED_CONFIDENCE = {
  minimumMatchedTerms: 2,
  minimumQueryCoverage: 0.5,
  minimumTitleOrKeywordTerms: 2,
}

const STOPWORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'barbados',
  'be',
  'by',
  'can',
  'do',
  'find',
  'for',
  'from',
  'get',
  'government',
  'how',
  'i',
  'in',
  'is',
  'looking',
  'me',
  'my',
  'need',
  'of',
  'on',
  'or',
  'please',
  's',
  'service',
  'services',
  'the',
  'to',
  'want',
  'what',
  'when',
  'where',
  'which',
  'who',
  'why',
  'with',
  'you',
  'your',
])

const TERM_NORMALIZATIONS: Record<string, string> = {
  center: 'centre',
  centers: 'centres',
  color: 'colour',
  colors: 'colours',
  labor: 'labour',
  license: 'licence',
  licensed: 'licence',
  licenses: 'licence',
  licences: 'licence',
  licensing: 'licence',
  notarize: 'notarised',
  notarized: 'notarised',
  organization: 'organisation',
  organizations: 'organisation',
  program: 'programme',
  programs: 'programmes',
  subsidized: 'subsidised',
}

const MATCH_OPTIONS: SearchOptions = {
  combineWith: 'AND',
  fuzzy: (term) => (term.length >= MIN_FUZZY_LENGTH ? 0.2 : false),
  maxFuzzy: 1,
  prefix: (term, index, terms) =>
    term.length >= MIN_PREFIX_LENGTH && index === terms.length - 1,
  weights: { fuzzy: 0.2, prefix: 0.4 },
}

const SEARCH_OPTIONS: SearchOptions = {
  ...MATCH_OPTIONS,
  boost: { title: 8, keywords: 5, description: 2, body: 0.2 },
}

const AUTOCOMPLETE_OPTIONS: SearchOptions = {
  ...MATCH_OPTIONS,
  fields: AUTOCOMPLETE_FIELDS,
  boost: { title: 8, keywords: 5 },
}

const RELAXED_OPTIONS: SearchOptions = {
  fields: IDENTITY_FIELDS,
  boost: { title: 8, keywords: 5, description: 2 },
  combineWith: 'OR',
  fuzzy: false,
  prefix: false,
}

function normalizeTerm(term: string): string {
  const lower = term.toLowerCase()
  return TERM_NORMALIZATIONS[lower] ?? lower
}

function processTerm(term: string): string | null {
  const normalized = normalizeTerm(term)
  return STOPWORDS.has(normalized) ? null : normalized
}

function tokenize(text: string): Array<string> {
  return text.normalize('NFKC').split(TOKEN_SEPARATOR).filter(Boolean)
}

function meaningfulTerms(text: string): Array<string> {
  return tokenize(text)
    .map(processTerm)
    .filter((term): term is string => term !== null)
}

/** Normalize user input exactly as the search index does. */
export function normalizeSearchQuery(query: string): string {
  return [...new Set(meaningfulTerms(query))].join(' ')
}

function normalizeLiteralPrefix(text: string): string {
  return tokenize(text).map(normalizeTerm).join(' ')
}

const NO_EXTRA: readonly ApiV2SearchDocument[] = []
const NO_CATEGORIES: readonly ListedCategory[] = []

let staticDocuments: Map<string, IndexDoc> | undefined

/** The registry pages, analysed once: the costly part of building the index. */
function getStaticDocuments(): Map<string, IndexDoc> {
  if (staticDocuments) return staticDocuments
  staticDocuments = new Map()

  for (const page of PAGES) {
    if (isSubPage(page)) continue
    const document: IndexDoc = {
      id: `service:${page.url}`,
      title: page.frontmatter.title,
      description: page.frontmatter.description ?? '',
      body: analyzeContentMarkdown(page.body, { frontmatter: false }).text,
      keywords: page.frontmatter.keywords?.join(' ') ?? '',
      href: `/${page.url}`,
      digital: isDigitalService(page),
      kind: 'service',
      gated: true,
    }
    staticDocuments.set(document.id, document)
  }

  return staticDocuments
}

function buildIndex(extra: readonly ApiV2SearchDocument[]): {
  engine: MiniSearch<IndexDoc>
  documents: Map<string, IndexDoc>
} {
  const documents = new Map(getStaticDocuments())

  // api_v2's public pages, replacing a static copy at the same url.
  for (const page of extra) {
    const href = sitePath(page.url)
    const document: IndexDoc = {
      id: `service:${href.slice(1)}`,
      title: page.title,
      description: page.description ?? '',
      body: page.chunks
        .map((chunk) => [chunk.heading, chunk.body].filter(Boolean).join(' '))
        .join(' '),
      keywords: page.keywords.join(' '),
      href,
      digital: page.digital,
      kind: 'service',
      gated: false,
    }
    documents.set(document.id, document)
  }

  const engine = new MiniSearch<IndexDoc>({
    idField: 'id',
    fields: INDEX_FIELDS,
    tokenize,
    processTerm,
    searchOptions: SEARCH_OPTIONS,
  })
  engine.addAll([...documents.values()])
  return { engine, documents }
}

let index:
  | {
      extra: readonly ApiV2SearchDocument[]
      built: ReturnType<typeof buildIndex>
    }
  | undefined

/** The index, rebuilt only when api_v2's documents change; every empty list is the same. */
function getIndex(
  documents: readonly ApiV2SearchDocument[],
): ReturnType<typeof buildIndex> {
  const extra = documents.length > 0 ? documents : NO_EXTRA
  if (index?.extra !== extra) index = { extra, built: buildIndex(extra) }
  return index.built
}

function toSearchHit(document: IndexDoc): SearchHit {
  return {
    id: document.id,
    title: document.title,
    description: document.description,
    href: document.href,
    digital: document.digital,
    kind: document.kind,
  }
}

function matchedTermCount(
  result: SearchResult,
  fields: ReadonlyArray<string>,
): number {
  return Object.values(result.match).filter((matchedFields) =>
    fields.some((field) => matchedFields.includes(field)),
  ).length
}

function identityTier(result: SearchResult): number {
  const matchesAllTermsIn = (field: string) =>
    matchedTermCount(result, [field]) >= result.queryTerms.length

  if (matchesAllTermsIn('title')) return 3
  if (matchesAllTermsIn('keywords')) return 2
  if (matchesAllTermsIn('description')) return 1
  return 0
}

function rankingTier(
  result: SearchResult,
  document: { title: string } | undefined,
  queryTerms: ReadonlyArray<string>,
): number {
  const title = document ? meaningfulTerms(document.title).join(' ') : ''
  const query = queryTerms.join(' ')

  if (title === query) return 5
  if (` ${title} `.includes(` ${query} `)) return 4
  return identityTier(result)
}

/** A result with the ranking tier it was sorted by. */
interface RankedResult {
  result: SearchResult
  tier: number
}

/** A hit with its ranking tier, so services and categories can be merged. */
interface TieredHit {
  tier: number
  hit: SearchHit
}

/** Results in display order. Each tier is worked out once and kept. */
function rankResults(
  results: Array<SearchResult>,
  documents: ReadonlyMap<string, IndexDoc>,
  queryTerms: ReadonlyArray<string>,
): Array<RankedResult> {
  const title = (result: SearchResult) =>
    documents.get(String(result.id))?.title ?? ''
  return results
    .map((result) => ({
      result,
      tier: rankingTier(result, documents.get(String(result.id)), queryTerms),
    }))
    .sort(
      (left, right) =>
        right.tier - left.tier ||
        right.result.score - left.result.score ||
        title(left.result).localeCompare(title(right.result)),
    )
}

function isStrongStrictResult(result: SearchResult): boolean {
  return (
    result.queryTerms.length > 1 ||
    matchedTermCount(result, AUTOCOMPLETE_FIELDS) > 0
  )
}

function isStrongRelaxedResult(
  result: SearchResult,
  queryTermCount: number,
): boolean {
  const matchedTerms = result.queryTerms.length
  return (
    matchedTerms >= RELAXED_CONFIDENCE.minimumMatchedTerms &&
    matchedTerms / queryTermCount >= RELAXED_CONFIDENCE.minimumQueryCoverage &&
    matchedTermCount(result, AUTOCOMPLETE_FIELDS) >=
      RELAXED_CONFIDENCE.minimumTitleOrKeywordTerms
  )
}

function visibleHits(
  ranked: ReadonlyArray<RankedResult>,
  documents: ReadonlyMap<string, IndexDoc>,
  viewer: ViewLevel,
  overlay?: ReadonlyMap<string, ViewLevel>,
): Array<TieredHit> {
  return ranked.flatMap(({ result, tier }) => {
    const document = documents.get(String(result.id))
    if (
      !document ||
      (document.gated && !isUrlVisible(document.href.slice(1), viewer, overlay))
    ) {
      return []
    }
    return [{ tier, hit: toSearchHit(document) }]
  })
}

function rankedServiceResults(
  engine: MiniSearch<IndexDoc>,
  documents: ReadonlyMap<string, IndexDoc>,
  normalized: string,
  queryTerms: ReadonlyArray<string>,
): Array<RankedResult> {
  const strictIdentityResults = engine
    .search(normalized, { fields: IDENTITY_FIELDS })
    .filter(isStrongStrictResult)

  if (strictIdentityResults.length > 0) {
    const identityMatches = new Set(
      strictIdentityResults.map((result) => String(result.id)),
    )
    return rankResults(
      engine
        .search(normalized)
        .filter((result) => identityMatches.has(String(result.id))),
      documents,
      queryTerms,
    )
  }

  const relaxedResults = engine
    .search(normalized, RELAXED_OPTIONS)
    .filter((result) => isStrongRelaxedResult(result, queryTerms.length))

  return rankResults(relaxedResults, documents, queryTerms)
}

/**
 * Category pages whose title holds every query word (#3965). Titles only: a
 * description's broad words ("taxes", "benefits") would send searches for
 * services we don't have to a category. The list is the one the home page
 * shows, so visibility is already decided; it is a dozen entries, so the
 * index is built per search.
 */
function categoryMatches(
  categories: readonly ListedCategory[],
  normalized: string,
  queryTerms: ReadonlyArray<string>,
): Array<TieredHit> {
  if (categories.length === 0) return []

  const hits = new Map<string, SearchHit>()
  for (const category of categories) {
    const href = sitePath(category.href)
    hits.set(`category:${href}`, {
      id: `category:${href}`,
      title: category.title,
      description: category.description ?? '',
      href,
      digital: false,
      kind: 'category',
    })
  }

  const engine = new MiniSearch<SearchHit>({
    idField: 'id',
    fields: ['title'],
    tokenize,
    processTerm,
  })
  engine.addAll([...hits.values()])

  // MiniSearch returns best score first, and the sort is stable, so each
  // tier keeps that order.
  return engine
    .search(normalized, MATCH_OPTIONS)
    .flatMap((result) => {
      const hit = hits.get(String(result.id))
      return hit ? [{ tier: rankingTier(result, hit, queryTerms), hit }] : []
    })
    .sort((left, right) => right.tier - left.tier)
}

/**
 * Services and categories in one list, by ranking tier. A tie goes to the
 * service, so `birth` still leads with a birth service and `education` leads
 * with the Education category. Both lists arrive sorted by tier.
 */
function mergeByTier(
  services: ReadonlyArray<TieredHit>,
  categories: ReadonlyArray<TieredHit>,
): Array<SearchHit> {
  const merged: Array<SearchHit> = []
  let next = 0
  for (const service of services) {
    while (next < categories.length && categories[next].tier > service.tier) {
      merged.push(categories[next++].hit)
    }
    merged.push(service.hit)
  }
  for (; next < categories.length; next++) merged.push(categories[next].hit)
  return merged
}

export function search(
  query: string,
  viewer: ViewLevel = 'public',
  overlay?: ReadonlyMap<string, ViewLevel>,
  extra: readonly ApiV2SearchDocument[] = NO_EXTRA,
  categories: readonly ListedCategory[] = NO_CATEGORIES,
): Array<SearchHit> {
  const normalized = normalizeSearchQuery(query)
  if (!normalized) return []

  const { engine, documents } = getIndex(extra)
  const queryTerms = normalized.split(' ')
  return mergeByTier(
    visibleHits(
      rankedServiceResults(engine, documents, normalized, queryTerms),
      documents,
      viewer,
      overlay,
    ),
    categoryMatches(categories, normalized, queryTerms),
  )
}

export function suggest(
  query: string,
  viewer: ViewLevel = 'public',
  overlay?: ReadonlyMap<string, ViewLevel>,
  extra: readonly ApiV2SearchDocument[] = NO_EXTRA,
): Array<SearchHit> {
  const trimmed = query.trim()
  if (trimmed.length < MIN_SUGGESTION_LENGTH) return []

  const { engine, documents } = getIndex(extra)
  const normalizedPrefix = normalizeLiteralPrefix(trimmed)
  const normalizedQuery = normalizeSearchQuery(trimmed)
  const titlePrefixDocuments = [...documents.values()]
    .filter((document) =>
      normalizeLiteralPrefix(document.title).startsWith(normalizedPrefix),
    )
    .sort((left, right) => left.title.localeCompare(right.title))
  const searchDocuments = normalizedQuery
    ? rankResults(
        engine.search(normalizedQuery, AUTOCOMPLETE_OPTIONS),
        documents,
        normalizedQuery.split(' '),
      ).flatMap(({ result }) => documents.get(String(result.id)) ?? [])
    : []

  const suggestions: Array<SearchHit> = []
  const seen = new Set<string>()
  for (const document of [...titlePrefixDocuments, ...searchDocuments]) {
    if (
      seen.has(document.id) ||
      (document.gated && !isUrlVisible(document.href.slice(1), viewer, overlay))
    ) {
      continue
    }
    seen.add(document.id)
    suggestions.push(toSearchHit(document))
    if (suggestions.length === MAX_SUGGESTIONS) break
  }
  return suggestions
}
