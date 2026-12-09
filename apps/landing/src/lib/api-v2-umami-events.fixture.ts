import type { PageResponse } from './api-v2-page'

/**
 * `GET /pages` responses for the birth certificate service page and its
 * `/start` page, shaped as api_v2's `toPublicPage` returns them
 * (apps/api_v2/src/modules/page-visibility.ts). The bodies keep only the
 * Start links: the service page's "Complete the online form" link, which has an href and
 * so carries no Umami event, and the start page's "Start now" button, which
 * sends `start-click` with its `form-id`. The test checks the category, form and Start links
 * against api_v2's seed snapshot.
 */

const SERVICE_URL = '/family-birth-relationships/get-birth-certificate'
const TITLE = 'Get a copy of a birth certificate'
const CATEGORY_CRUMB = {
  name: 'Family, birth and relationships',
  url: '/family-birth-relationships',
}

export const SERVICE_PAGE: PageResponse = {
  url: SERVICE_URL,
  frontmatter: {
    title: TITLE,
    description:
      'Apply online to get a certified copy of a birth certificate for anyone whose birth was registered in Barbados. Certificates are issued by the Registration Department.',
    stage: 'alpha',
    service_type: 'digital',
  },
  body_markdown: [
    'This service can be used to get a copy of a birth certificate for anyone whose birth was registered in Barbados.',
    '## How to apply',
    `<a data-start-link href="${SERVICE_URL}/start">Complete the online form</a>`,
  ].join('\n\n'),
  form_id: 'get-birth-certificate',
  hide_start_links: false,
  breadcrumbs: [CATEGORY_CRUMB, { name: TITLE, url: SERVICE_URL }],
  published_at: '2026-01-22T00:00:00.000Z',
  content_updated_at: '2026-01-22T00:00:00.000Z',
  updated_at: '2026-01-22T00:00:00.000Z',
  category: 'family-birth-relationships',
  subcategory: null,
  visibility: 'public',
}

export const START_PAGE: PageResponse = {
  ...SERVICE_PAGE,
  url: `${SERVICE_URL}/start`,
  frontmatter: { title: TITLE, stage: 'alpha' },
  body_markdown: [
    'You should complete your application in one go.',
    '<a data-start-link>Start now</a>',
  ].join('\n\n'),
  breadcrumbs: [
    CATEGORY_CRUMB,
    { name: TITLE, url: SERVICE_URL },
    { name: TITLE, url: `${SERVICE_URL}/start` },
  ],
}
