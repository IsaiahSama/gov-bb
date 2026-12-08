import { describe, expect, it, vi } from 'vitest'
import type * as ReactRouter from '@tanstack/react-router'
import { renderToStaticMarkup } from 'react-dom/server'
import estate from '@api-v2-seed/estate.json'
import { CONTACTS } from '@api-v2-seed/collections'
import { STORMREADY_CONTACTS } from '@api-v2-seed/stormready-contacts'
import { contactRefs, resolveContactRecords } from './api-v2-collections'
import type { ContactRecords } from './api-v2-collections'
import { MarkdownContent } from '../components/markdown'
import { findPage } from '../content/registry'
import type { ContentPage } from '../content/registry'
import { resolveApiV2Page } from './api-v2-page'
import type { PageResponse } from './api-v2-page'
import type { Frontmatter } from './frontmatter'

/**
 * Every page api_v2 is seeded with must build the same page through
 * `fromApiV2` as landing's static registry builds from its markdown (#3135):
 * the same rendered HTML and the same frontmatter fields, except StormReady's
 * import-time contact conversion (#3261), whose labels and links must match.
 * No network: the
 * api_v2 response is built from the seed snapshot and read through
 * `resolveApiV2Page`, so the response schema parses every seeded page.
 *
 * Not covered: hidden Start links. Every response here has
 * `hide_start_links: false` and every seeded `/start` page is public, so
 * both sides render the Start links in full.
 */

// StartLink reads useLocation for analytics; stub it so form CTAs render
// without a router context.
vi.mock('@tanstack/react-router', async (orig) => ({
  ...(await orig<typeof ReactRouter>()),
  useLocation: () => ({ pathname: '/test' }),
}))

/** One page of the seed (`SeedPage` in apps/api_v2/src/seed-data/index.ts). */
interface SeedPage {
  url: string
  /** The page's own category row's slug; `served` turns it into the pair. */
  category: string | null
  visibility: string
  title: string
  description: string | null
  form_id: string | null
  published_at: string | null
  body_markdown: string
  /** Title and description are columns of their own. */
  frontmatter: Omit<PageResponse['frontmatter'], 'title' | 'description'>
}

// api_v2's committed snapshot; landing's project.json makes api_v2 an
// implicit dependency, so a change to it makes landing:test nx-affected.
const ESTATE: {
  categories: Array<{ slug: string; parent: string | null }>
  pages: SeedPage[]
} = estate

/**
 * The page as `GET /pages` returns it (`toPublicPage` in
 * apps/api_v2/src/modules/page-visibility.ts) after seeding: apps/api_v2/
 * src/seed.ts stores every page's `published_at`, public or not. The insert
 * trigger dates a page's `content_updated_at` from its `published_at`. `category`/`subcategory` restate
 * `categoryChain` in apps/api_v2/src/modules/navigation.ts; api_v2's
 * seed.test.ts checks the real mapping against the same snapshot.
 */
function served(page: SeedPage): PageResponse {
  const row = ESTATE.categories.find((c) => c.slug === page.category)
  const [category, subcategory] = row
    ? row.parent
      ? [row.parent, row.slug]
      : [row.slug, null]
    : [null, null]
  return {
    url: page.url,
    frontmatter: {
      ...page.frontmatter,
      title: page.title,
      ...(page.description ? { description: page.description } : {}),
    },
    body_markdown: page.body_markdown,
    form_id: page.form_id,
    hide_start_links: false,
    breadcrumbs: [],
    published_at: page.published_at,
    content_updated_at: page.published_at ?? undefined,
    updated_at: '2026-01-01T00:00:00.000Z',
    category,
    subcategory,
  }
}

const FIELDS = [
  'title',
  'description',
  'lede',
  'categories',
  'subcategory',
  'form_id',
  'publish_date',
  'stage',
  'service_type',
] as const satisfies ReadonlyArray<keyof Frontmatter>

type Field = (typeof FIELDS)[number]

/**
 * Differences known today. Each is asserted to STILL differ, so the fix that
 * removes one fails this test until its entry is deleted here.
 */
const KNOWN: Array<{ why: string; field: Field; urls: string[] }> = [
  {
    // A `/start` sub-page names no category, so the static page has `[]` and
    // analytics reports it as 'uncategorised'. api_v2 files it under its
    // parent's category (the database requires one).
    why: '/start sub-pages: parent category vs none',
    field: 'categories',
    urls: [
      'business-trade/sell-goods-services-beach-park/start',
      'family-birth-relationships/get-birth-certificate/start',
      'family-birth-relationships/get-death-certificate/start',
      'family-birth-relationships/get-marriage-certificate/start',
      'money-financial-support/get-a-primary-school-textbook-grant/start',
      'work-employment/apply-to-be-a-project-protege-mentor/start',
      'work-employment/apply-to-jobstart-plus-programme/start',
      'work-employment/register-for-community-sports-training-programme/start',
    ],
  },
]

/**
 * Seeded pages with no static page. Empty while the snapshot is regenerated
 * from landing content (#3136); add a url here only for a page seeded on purpose
 * without a static twin.
 */
const NO_STATIC_PAGE: string[] = []

/** The page's body and chrome as the catch-all route renders it. */
function render(
  page: ContentPage,
  contactRecords: ContactRecords = {},
): string {
  const formId = page.frontmatter.form_id
  return renderToStaticMarkup(
    <MarkdownContent
      hast={page.hast}
      frontmatter={page.frontmatter}
      availableForms={new Set(formId ? [formId] : [])}
      contactRecords={contactRecords}
    />,
  )
}

const seeded = ESTATE.pages.map((page) => page.url.replace(/^\//, ''))
const stormReadyUrl = 'health-and-emergency-services/stormready'
const seededContacts = {
  collection: CONTACTS,
  records: CONTACTS.records.map((data) => ({
    record_key: data.key,
    data,
  })),
}

describe('api_v2 render parity', () => {
  it('lists only seeded pages as known differences', () => {
    const listed = [...KNOWN.flatMap((known) => known.urls), ...NO_STATIC_PAGE]
    expect(listed.filter((url) => !seeded.includes(url))).toEqual([])
  })

  it('lists each difference once and never for a page with no static twin', () => {
    const pairs = KNOWN.flatMap((known) =>
      known.urls.map((url) => `${known.field} ${url}`),
    )
    expect(pairs.length).toBe(new Set(pairs).size)
    const urls = KNOWN.flatMap((known) => known.urls)
    expect(urls.filter((url) => NO_STATIC_PAGE.includes(url))).toEqual([])
  })

  it.each(ESTATE.pages.map((page, i) => [seeded[i], page] as const))(
    '%s',
    async (url, seed) => {
      const twin = findPage(url)
      if (NO_STATIC_PAGE.includes(url)) {
        expect(
          twin,
          `${url} now has a static page: remove it from NO_STATIC_PAGE`,
        ).toBeUndefined()
        return
      }
      expect(
        twin,
        `no static page for ${url}: regenerate the seed with pnpm --filter @govtech-bb/api-v2 seed-data`,
      ).toBeDefined()
      if (!twin) return

      const result = await resolveApiV2Page(
        'http://api.example',
        `/${url}`,
        async () => Response.json(served(seed)),
      )
      if (result.kind !== 'page')
        throw new Error(`no page for ${url}: ${JSON.stringify(result)}`)
      const api = result.page
      const known = KNOWN.filter((entry) => entry.urls.includes(url))
      // The HTML must match apart from the known differences: render the twin
      // with those fields as api_v2 has them.
      const expected = { ...twin.frontmatter }
      for (const { field } of known) {
        Object.assign(expected, { [field]: api.frontmatter[field] })
      }
      const readContacts = vi.fn(async () => Response.json(seededContacts))
      const refs = contactRefs(api.hast)
      const records = await resolveContactRecords(
        'http://api.example',
        refs,
        readContacts,
      )
      const html = render(api, records)
      const staticHtml = render({ ...twin, frontmatter: expected })
      if (url === stormReadyUrl) {
        expect(refs).toEqual(
          STORMREADY_CONTACTS.map(({ key }) => ({
            collection: 'contacts',
            record: key,
          })),
        )
        expect(readContacts).toHaveBeenCalledTimes(1)
        // Only the last section changes layout; static mode still needs no API.
        const section = '<h2 id="key-contacts-during-a-storm"'
        expect(html).toContain(section)
        expect(staticHtml).toContain(section)
        expect(html.split(section)[0]).toBe(staticHtml.split(section)[0])
        expect(html.match(/href="tel:[^"]+"/g)).toEqual(
          staticHtml.match(/href="tel:[^"]+"/g),
        )
        for (const { name, phone } of STORMREADY_CONTACTS) {
          expect(html).toContain(name)
          expect(html).toContain(phone)
          expect(staticHtml).toContain(name)
          expect(staticHtml).toContain(phone)
        }
        expect(html).not.toBe(staticHtml)
      } else {
        expect(html).toBe(staticHtml)
      }
      for (const field of FIELDS) {
        const differs = known.find((entry) => entry.field === field)
        if (differs) {
          expect(
            api.frontmatter[field],
            `${field} now matches (${differs.why}): remove ${url} from KNOWN`,
          ).not.toEqual(twin.frontmatter[field])
        } else {
          expect(api.frontmatter[field], field).toEqual(twin.frontmatter[field])
        }
      }
    },
  )
})

it('shows a changed StormReady phone number without changing the page', async () => {
  const seed = ESTATE.pages.find((page) => page.url === `/${stormReadyUrl}`)
  if (!seed) throw new Error('Missing StormReady seed page')
  const result = await resolveApiV2Page(
    'http://api.example',
    seed.url,
    async () => Response.json(served(seed)),
  )
  if (result.kind !== 'page') throw new Error('StormReady did not resolve')
  const page = result.page
  const refs = contactRefs(page.hast)
  const before = await resolveContactRecords(
    'http://api.example',
    refs,
    async () => Response.json(seededContacts),
  )
  const after = await resolveContactRecords(
    'http://api.example',
    refs,
    async () =>
      Response.json({
        ...seededContacts,
        records: seededContacts.records.map((record) =>
          record.record_key === 'dem-emergency-line'
            ? { ...record, data: { ...record.data, phone: '246-438-0000' } }
            : record,
        ),
      }),
  )
  expect(render(page, before)).toContain('href="tel:+12464387575"')
  expect(render(page, after)).toContain('href="tel:+12464380000"')
  expect(render(page, after)).not.toContain('246-438-7575')
})

describe('"Last updated" date (#3105)', () => {
  const lastUpdated = async (
    dates: Pick<PageResponse, 'published_at' | 'content_updated_at'>,
  ) => {
    const seed = ESTATE.pages.find((page) => page.visibility === 'public')
    if (!seed) throw new Error('The seed snapshot has no public page')
    const result = await resolveApiV2Page(
      'http://api.example',
      seed.url,
      async () => Response.json({ ...served(seed), ...dates }),
    )
    if (result.kind !== 'page') throw new Error(JSON.stringify(result))
    return render(result.page).match(/Last updated on (.+?)</)?.[1]
  }

  it('dates an evening edit by its day in Barbados', async () => {
    expect(
      await lastUpdated({
        published_at: '2026-01-22T00:00:00.000Z',
        content_updated_at: '2026-10-30T02:00:00.000Z',
      }),
    ).toBe('October 29th, 2026')
  })

  it('keeps an imported date on its calendar day, backfilled or not', async () => {
    const imported = '2026-01-22T00:00:00.000Z'
    expect(
      await lastUpdated({
        published_at: imported,
        content_updated_at: imported,
      }),
    ).toBe('January 22nd, 2026')
    expect(
      await lastUpdated({
        published_at: imported,
        content_updated_at: undefined,
      }),
    ).toBe('January 22nd, 2026')
  })
})
