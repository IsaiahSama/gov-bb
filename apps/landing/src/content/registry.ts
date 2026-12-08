import { PARENT_PATHS } from '../lib/breadcrumb-hierarchy'
import { FrontmatterSchema, titleFromSlug } from '../lib/frontmatter'
import type { Frontmatter, ViewLevel } from '../lib/frontmatter'
import type { Root } from 'hast'
import type { ComponentType } from 'react'
import { bakeStartLinkFormId } from '../utils/markdown/plugins'
import { CATEGORIES, CATEGORY_BY_SLUG, getSubcategory } from './categories'
import type { Category } from './categories'
import { FeatureMetaSchema } from './feature-meta'

export interface ContentPage {
  /** Relative slug derived from filename, e.g. "register-a-birth" or "register-a-birth/start". */
  slug: string
  /** Full URL path with category prefix when present. */
  url: string
  frontmatter: Frontmatter
  /** Raw markdown body, kept for the search index. Empty for feature pages. */
  body: string
  /** Build-time compiled body (see `vite-plugin-markdown.ts`). Empty root for feature pages. */
  hast: Root
  /** For a co-located `.tsx` page: its component, rendered instead of `hast`. */
  Component?: ComponentType<{ data?: unknown }>
  /**
   * For a co-located `.tsx` page that exports one: its `loader`, which the
   * catch-all's loader runs; the result is the component's `data` prop.
   */
  loader?: () => Promise<unknown>
  /**
   * A co-located page `.tsx` renders its own title/layout, so the catch-all
   * renders it bare inside the shell rather than through the markdown chrome.
   */
  selfRendered?: boolean
}

/** Shape each `*.md` file is compiled to by `vite-plugin-markdown.ts`. */
interface MarkdownModule {
  frontmatter: Record<string, unknown>
  body: string
  hast: Root
}

const EMPTY_HAST: Root = { type: 'root', children: [] }

function slugFromPath(path: string): string {
  return path
    .replace(/^\.\//, '')
    .replace(/\/index\.(mdx?|tsx)$/, '')
    .replace(/\.(mdx?|tsx)$/, '')
}

/** The slug one level up (`a/b/c` → `a/b`), or undefined at the top level. */
function parentSlug(slug: string): string | undefined {
  const i = slug.lastIndexOf('/')
  return i === -1 ? undefined : slug.slice(0, i)
}

/**
 * Strip a leading `<category>/<subcategory>/` or `<category>/` prefix from the slug
 * when content files are nested under those directories. The URL is then rebuilt
 * from category + subcategory + remaining leaf, so nesting on disk doesn't double up.
 */
function leafFromSlug(
  slug: string,
  category: string | undefined,
  subcategory: string | undefined,
): string {
  if (category && subcategory) {
    const prefix = `${category}/${subcategory}/`
    if (slug.startsWith(prefix)) return slug.slice(prefix.length)
  }
  if (category) {
    const prefix = `${category}/`
    if (slug.startsWith(prefix)) return slug.slice(prefix.length)
  }
  return slug
}

const modules = import.meta.glob<MarkdownModule>('./**/*.md', { eager: true })

/**
 * Validate a page's raw frontmatter and derive its slug, canonical URL and
 * typed Frontmatter. Shared by `.md` (hast body) and `.mdx` (React component)
 * pages so both reach listings, search, breadcrumbs and the visibility gate
 * through identical rules.
 */
function buildBasePage(
  path: string,
  rawFrontmatter: unknown,
): { slug: string; url: string; frontmatter: Frontmatter; formId?: string } {
  const slug = slugFromPath(path)
  const parsed = FrontmatterSchema.safeParse(rawFrontmatter)
  if (!parsed.success) {
    throw new Error(
      `Invalid frontmatter in src/content/${path.replace(/^\.\//, '')}: ${parsed.error.message}`,
    )
  }
  const raw = parsed.data
  const categories = Array.from(
    new Set([
      ...(raw.category ? [raw.category] : []),
      ...(raw.categories ?? []),
    ]),
  )
  for (const catSlug of categories) {
    if (!CATEGORY_BY_SLUG[catSlug]) {
      throw new Error(
        `Page "${slug}" references unknown category "${catSlug}". Add it to src/content/categories.ts.`,
      )
    }
  }
  if (raw.subcategory) {
    const owningCategory = categories.find((catSlug) =>
      Boolean(getSubcategory(catSlug, raw.subcategory!)),
    )
    if (!owningCategory) {
      throw new Error(
        `Page "${slug}" sets subcategory "${raw.subcategory}" but none of its categories declare it. Add the sub-category to src/content/categories.ts or remove the field.`,
      )
    }
  }
  const frontmatter: Frontmatter = {
    title: raw.title ?? titleFromSlug(slug),
    description: raw.description,
    lede: raw.lede,
    categories,
    subcategory: raw.subcategory,
    publish_date: raw.publish_date,
    source_url: raw.source_url,
    stage: raw.stage,
    visibility: raw.visibility,
    service_type: raw.service_type,
    form_id: raw.form_id,
    keywords: raw.keywords,
  }
  /** Canonical URL: category + optional subcategory + leaf; uncategorised pages live at the root. */
  const primaryCategory = categories[0]
  const leaf = leafFromSlug(slug, primaryCategory, raw.subcategory)
  const urlParts = [primaryCategory, raw.subcategory, leaf].filter(
    (part): part is string => Boolean(part),
  )
  const url = urlParts.join('/')
  return { slug, url, frontmatter, formId: raw.form_id }
}

const markdownPages: Array<ContentPage> = Object.entries(modules).map(
  ([path, mod]) => {
    const { slug, url, frontmatter, formId } = buildBasePage(
      path,
      mod.frontmatter,
    )
    bakeStartLinkFormId(mod.hast, formId)
    return { slug, url, frontmatter, body: mod.body, hast: mod.hast }
  },
)

/**
 * A service folder can also hold a co-located page `.tsx` — an interactive page
 * (e.g. a checklist) sitting beside its `index.md` and its `-ui`/`-data`. It
 * exports `default` (the page component) and `meta` (validated like
 * frontmatter), and may export `loader`, for data read at request time
 * (#4081). The page renders its own layout, so `selfRendered` tells the
 * catch-all to render it bare inside the shell. `.tsx` inside dash-prefixed
 * dirs (`-ui`/`-data`/…) are the service's private modules, NOT pages.
 */
// Exclude dash-prefixed dirs in the PATTERN (not a post-filter): the glob emits
// a static `import { default }`/`import { meta }` for every match, so a `-ui`
// component lacking those exports would be a build-time MISSING_EXPORT.
const tsxPageDefaults = import.meta.glob(['./**/*.tsx', '!./**/-*/**'], {
  eager: true,
  import: 'default',
})
const tsxPageMetas = import.meta.glob(['./**/*.tsx', '!./**/-*/**'], {
  eager: true,
  import: 'meta',
})
// The whole module: `loader` is optional, and a named import of an export a
// page lacks is a MISSING_EXPORT.
const tsxPageModules = import.meta.glob<Pick<ContentPage, 'loader'>>(
  ['./**/*.tsx', '!./**/-*/**'],
  { eager: true },
)

const tsxPages: Array<ContentPage> = Object.keys(tsxPageDefaults).map(
  (path) => {
    const meta = tsxPageMetas[path]
    if (!meta) {
      throw new Error(
        `Content page ${path.replace(/^\.\//, 'src/content/')} must "export const meta = { … }".`,
      )
    }
    const { slug, url, frontmatter } = buildBasePage(path, meta)
    return {
      slug,
      url,
      frontmatter,
      body: '',
      hast: EMPTY_HAST,
      Component: tsxPageDefaults[path] as ContentPage['Component'],
      loader: tsxPageModules[path].loader,
      selfRendered: true,
    }
  },
)

/**
 * Co-located feature modules self-register here. An interactive feature lives in
 * its own folder under src/routes/<url>/ with a `-meta.ts` (the leading dash
 * makes TanStack's router generator ignore it, and its sibling `-ui`/`-data`/
 * `-lib` dirs, while the route files alongside become real routes). Each META is
 * validated and folded into the same list as markdown services, so listings,
 * search, breadcrumbs and the preview gate treat them identically with no
 * per-feature code. Adding a feature never touches this file.
 */
// Import only the named `META` export, not each module's full namespace. The
// namespace form makes the Rolldown-based bundler (Vite 8) wrap every matched
// module in an `__exportAll(...)` helper call; in the SSR build that helper
// collided with a hoisted local of the same name, throwing
// "TypeError: __exportAll is not a function" at module init and 500ing every
// page. Selecting the single export we use sidesteps the namespace wrappers
// (and is what this code wants anyway).
const featureMetaModules = import.meta.glob('../routes/**/-meta.ts', {
  eager: true,
  import: 'META',
})

const featurePages: Array<ContentPage> = Object.entries(featureMetaModules).map(
  ([path, meta_]) => {
    const parsed = FeatureMetaSchema.safeParse(meta_)
    if (!parsed.success) {
      throw new Error(
        `Invalid META in ${path.replace(/^\.\.\//, 'src/')}: ${parsed.error.message}`,
      )
    }
    const meta = parsed.data
    if (!CATEGORY_BY_SLUG[meta.category]) {
      throw new Error(
        `Feature "${meta.url}" references unknown category "${meta.category}". Add it to src/content/categories.ts.`,
      )
    }
    if (meta.subcategory && !getSubcategory(meta.category, meta.subcategory)) {
      throw new Error(
        `Feature "${meta.url}" sets subcategory "${meta.subcategory}" but category "${meta.category}" does not declare it.`,
      )
    }
    const frontmatter: Frontmatter = {
      title: meta.title,
      description: meta.description,
      categories: [meta.category],
      subcategory: meta.subcategory,
      visibility: meta.visibility,
      keywords: meta.keywords,
      // A feature is an interactive tool, so it is an alpha digital service:
      // set here rather than in each META, which is how one went missing from
      // /services before (#4016).
      stage: 'alpha',
      service_type: 'digital',
    }
    // Match the canonical key emitted by loadFeatureRouteServices for flags.
    const slug = meta.url
    return {
      slug,
      url: meta.url,
      frontmatter,
      body: '',
      hast: EMPTY_HAST,
    }
  },
)

// A `.md` and a co-located `.tsx` resolving to the same slug would silently
// shadow one another, so fail fast — like every other content-config mistake.
const contentSlugs = new Set<string>()
for (const page of [...markdownPages, ...tsxPages]) {
  if (contentSlugs.has(page.slug)) {
    throw new Error(
      `Duplicate content slug "${page.slug}" — two content files resolve to the same page.`,
    )
  }
  contentSlugs.add(page.slug)
}

const ownUrlPages: Array<ContentPage> = [
  ...markdownPages,
  ...tsxPages,
  ...featurePages,
]
const pageBySlug = new Map(ownUrlPages.map((p) => [p.slug, p]))

/**
 * A step page (its parent slug is itself a page, e.g. `<service>/start`) hangs
 * off its parent's URL, so it needs no `category` of its own.
 */
function urlWithParent(page: ContentPage): string {
  const parent = parentSlug(page.slug)
  const parentPage = parent ? pageBySlug.get(parent) : undefined
  if (!parentPage) return page.url
  const leaf = page.slug.slice(page.slug.lastIndexOf('/') + 1)
  return `${urlWithParent(parentPage)}/${leaf}`
}

export const PAGES: Array<ContentPage> = ownUrlPages.map((page) => ({
  ...page,
  url: urlWithParent(page),
}))

const BY_URL = new Map(PAGES.map((p) => [p.url, p]))
const BY_SLUG = new Map(PAGES.map((p) => [p.slug, p]))

export function findPage(urlPath: string): ContentPage | undefined {
  return BY_URL.get(urlPath.replace(/^\/+|\/+$/g, ''))
}

/**
 * A page is a sub-page when its parent *slug* is itself a page — e.g. the
 * `calculate-severance-pay/start` step lives in the same directory as the
 * service page `calculate-severance-pay` (its `index.md`). Sub-pages are
 * reached from their parent's detail page, so they are excluded from
 * category/subcategory listings to avoid duplicate entries.
 *
 * Keyed on slug, not URL: the slug mirrors the on-disk directory structure
 * and is independent of categories, so this stays correct when a service
 * lives in more than one category (the URL only carries the primary one).
 * Pages nested only under a category/subcategory directory — with no parent
 * page — are not sub-pages and stay listed.
 */
export function isSubPage(page: ContentPage): boolean {
  const parent = parentSlug(page.slug)
  return parent !== undefined && BY_SLUG.has(parent)
}

/** Numeric rank of a view level — higher is more restricted / more privileged. */
const RANK: Record<ViewLevel, number> = { public: 0, preview: 1, draft: 2 }

/** Whether a viewer holding `viewer` may see content requiring `required`. */
function viewerMeets(viewer: ViewLevel, required: ViewLevel): boolean {
  return RANK[viewer] >= RANK[required]
}

/**
 * A service is "digital" — completed online — when it has a form to submit or
 * is an interactive tool (calculators, the bank-holiday lookup, etc.); anything
 * else is informational. Tools carry `service_type: digital`; forms imply it.
 */
export function isDigitalService(page: ContentPage): boolean {
  return (
    Boolean(page.frontmatter.form_id) ||
    page.frontmatter.service_type === 'digital'
  )
}

/**
 * A slug's own visibility, with an optional runtime `overlay` (from
 * `service_status`) taking precedence over the baked frontmatter default.
 *
 * The overlay is keyed by the platform's **canonical service key** — `form_id`
 * when the service has a form, else the content slug (see feature-flagging
 * `catalogue.ts` / the seed tool, #1898). So a form-backed service is looked up
 * by its `form_id`, not its content slug; a slug present under that key uses the
 * overlaid level, otherwise it falls back to frontmatter (`undefined` for an
 * intermediate directory with no page).
 */
function overlaidVisibilityOf(
  overlay?: ReadonlyMap<string, ViewLevel>,
): (slug: string) => ViewLevel | undefined {
  return (slug) => {
    const page = BY_SLUG.get(slug)
    const canonicalKey = page?.frontmatter.form_id ?? slug
    return overlay?.get(canonicalKey) ?? page?.frontmatter.visibility
  }
}

/**
 * A page's *effective* level: the most restricted of its own `visibility` and
 * every ancestor page's. Walking ancestors by slug means flagging a service's
 * `index.md` as `preview`/`draft` automatically gates its `/start` (and other)
 * sub-pages, which sit at `<service>/<leaf>`. Slug-keyed (not URL) so it is
 * independent of the category prefix — a sub-page's URL hangs off its parent's,
 * but its slug is always `<parentSlug>/<leaf>`.
 *
 * An optional `overlay` (the runtime `service_status` visibility map) overrides
 * the frontmatter default per slug — see `overlaidVisibilityOf`.
 */
export function pageLevel(
  page: ContentPage,
  overlay?: ReadonlyMap<string, ViewLevel>,
): ViewLevel {
  return resolvePageLevel(page.slug, overlaidVisibilityOf(overlay))
}

/**
 * Pure core of {@link pageLevel}, decoupled from module state for testing: walk
 * `slug` and each ancestor slug, returning the highest-ranked level found.
 * `visibilityOf` returns the *own* visibility of a slug, or undefined if no
 * page sits at that slug (intermediate directory).
 */
export function resolvePageLevel(
  slug: string,
  visibilityOf: (slug: string) => ViewLevel | undefined,
): ViewLevel {
  let effective: ViewLevel = 'public'
  let current: string | undefined = slug
  while (current) {
    const own = visibilityOf(current)
    if (own && RANK[own] > RANK[effective]) effective = own
    current = parentSlug(current)
  }
  return effective
}

/** A page is visible when the viewer's level meets the page's required level. */
export function isVisible(
  page: ContentPage,
  viewer: ViewLevel,
  overlay?: ReadonlyMap<string, ViewLevel>,
): boolean {
  return viewerMeets(viewer, pageLevel(page, overlay))
}

/**
 * The effective level of the page at `url`. Used by the static
 * `<service>/form` routes to gate themselves on their owning service page, and
 * to decide `noindex` (anything non-public is noindexed). Unknown URLs are
 * treated as `public` (fail-open: a missing page already 404s through its own
 * route).
 */
export function urlLevel(
  url: string,
  overlay?: ReadonlyMap<string, ViewLevel>,
): ViewLevel {
  const page = findPage(url)
  return page ? pageLevel(page, overlay) : 'public'
}

/** Whether a viewer at `viewer` may see the page at `url`. */
export function isUrlVisible(
  url: string,
  viewer: ViewLevel,
  overlay?: ReadonlyMap<string, ViewLevel>,
): boolean {
  return viewerMeets(viewer, urlLevel(url, overlay))
}

/**
 * The effective level of this page's `<slug>/start` sub-page, or `public` when
 * there is none. Drives hiding the online-application method on a still-public
 * parent page (see rehype-hide-start-links) when the viewer can't see the
 * `/start` step: a page with no `/start` sub-page resolves to `public` and
 * keeps its existing manifest-gated behaviour.
 */
export function startSubPageLevel(
  page: ContentPage,
  overlay?: ReadonlyMap<string, ViewLevel>,
): ViewLevel {
  const start = BY_SLUG.get(`${page.slug}/start`)
  return start ? pageLevel(start, overlay) : 'public'
}

/**
 * Whether a viewer at `viewer` may see this page's `/start` sub-page. False
 * means the online-application method is hidden for them (the step is gated
 * above their level); a page with no `/start` sub-page is always "visible"
 * (its level resolves to `public`), so nothing is hidden.
 */
export function isStartSubPageVisible(
  page: ContentPage,
  viewer: ViewLevel,
  overlay?: ReadonlyMap<string, ViewLevel>,
): boolean {
  return viewerMeets(viewer, startSubPageLevel(page, overlay))
}

/**
 * Canonical URL keyed by a page's leaf slug (last path segment). Used to
 * rewrite the bare-slug links authored in organisation content — e.g. a
 * ministry listing `/get-a-document-notarised` — to the category-prefixed
 * route that actually resolves
 * (`/travel-id-citizenship/get-a-document-notarised`).
 * Leaves shared by multiple pages (e.g. step pages named `start`) are
 * ambiguous and dropped so they never resolve to the wrong page.
 */
const URL_BY_LEAF = (() => {
  const byLeaf = new Map<string, string>()
  const ambiguous = new Set<string>()
  for (const p of PAGES) {
    const leaf = p.url.split('/').pop()
    if (!leaf) continue
    if (byLeaf.has(leaf)) ambiguous.add(leaf)
    else byLeaf.set(leaf, p.url)
  }
  for (const leaf of ambiguous) byLeaf.delete(leaf)
  return byLeaf
})()

/**
 * Resolve an authored service link to the canonical site path. Handles an
 * already-correct path (unchanged) and a bare service slug (rewritten to its
 * category-prefixed URL). Anything else — external/mailto/tel links, org
 * paths, or an unknown slug — is returned unchanged so a link is never
 * silently broken or mis-pointed.
 */
export function resolveServiceHref(href: string): string {
  if (!href.startsWith('/')) return href
  const key = href.replace(/^\/+|\/+$/g, '')
  if (!key) return href
  if (BY_URL.has(key)) return `/${key}`
  if (!key.includes('/')) {
    const url = URL_BY_LEAF.get(key)
    if (url) return `/${url}`
  }
  return href
}

/**
 * Resolve a bare single-segment service slug (e.g. `get-marriage-certificate`)
 * to the canonical category-prefixed URL a permanent redirect should point at,
 * or `undefined` when no redirect is warranted (#2145). The catch-all route
 * consults this just before 404ing, so an intuitive bare slug lands on the page
 * that exists instead of a dead end.
 *
 * Returns the bare canonical URL (no leading slash, matching how `PAGES`/
 * `URL_BY_LEAF` store URLs — the caller prepends `/`), or `undefined` —
 * leaving the caller to 404 — when the slug:
 *   - is empty or multi-segment (sub-page slugs like `.../start` are out of
 *     scope; only top-level service slugs redirect);
 *   - has an ambiguous leaf shared by multiple pages (`URL_BY_LEAF` drops these,
 *     so we never guess which page was meant);
 *   - resolves to a page whose canonical URL *is* the bare slug — a top-level
 *     page with no category prefix — where redirecting would loop it to itself;
 *   - resolves to a page the viewer may not see — a redirect must never reveal
 *     (or even hint at the existence of) a page `isVisible` would have hidden.
 */
export function resolveBareSlugRedirect(
  slug: string,
  viewer: ViewLevel,
  overlay?: ReadonlyMap<string, ViewLevel>,
): string | undefined {
  const key = slug.replace(/^\/+|\/+$/g, '')
  if (!key || key.includes('/')) return undefined
  const url = URL_BY_LEAF.get(key)
  if (!url || url === key) return undefined
  if (!isUrlVisible(url, viewer, overlay)) return undefined
  return url
}

/**
 * The listable service pages of a category at the viewer's level: non-sub-page
 * pages that claim the category and are visible. Sub-category pages are included
 * (they carry the parent slug in `categories`); callers narrow by subcategory.
 * A page the breadcrumb hierarchy hangs off another page is reached from that
 * parent, so it is left out here too — it stays searchable, unlike a sub-page.
 * The single source for "what shows under a category" — both the category
 * listings and the visibility gate read it, so they can never disagree.
 */
export function categoryServices(
  categorySlug: string,
  viewer: ViewLevel,
  overlay?: ReadonlyMap<string, ViewLevel>,
): Array<ContentPage> {
  return PAGES.filter(
    (p) =>
      p.frontmatter.categories.includes(categorySlug) &&
      !isSubPage(p) &&
      !(p.url in PARENT_PATHS) &&
      isVisible(p, viewer, overlay),
  )
}

/**
 * A category is visible when it has at least one listable service at the
 * viewer's level. A category whose only services are gated above the viewer (or
 * that has none) is dropped from the home list and 404s when visited directly; a
 * reviewer whose level reaches those services still sees it.
 */
export function isCategoryVisible(
  category: Category,
  viewer: ViewLevel,
  overlay?: ReadonlyMap<string, ViewLevel>,
): boolean {
  return categoryServices(category.slug, viewer, overlay).length > 0
}

export { CATEGORIES, CATEGORY_BY_SLUG }

export function getCategoryTitle(slug: string): string | undefined {
  return CATEGORY_BY_SLUG[slug]?.title
}

export function getSubcategoryTitle(
  categorySlug: string,
  subcategorySlug: string,
): string | undefined {
  return getSubcategory(categorySlug, subcategorySlug)?.title
}

export function getPageTitle(slug: string): string | undefined {
  return PAGES.find((p) => p.slug.split('/').pop() === slug)?.frontmatter.title
}
