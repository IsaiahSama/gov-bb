/**
 * One page per landing template. The visual parity check
 * (templates.visual.ts, #3142) and the Lighthouse check
 * (.github/workflows/landing-v2-perf.yml, #3151) both use this list.
 *
 * `source` is the `x-content-source` the api_v2 host must send: `api_v2`
 * for every template except the self-rendered page, which must still come
 * from static. An exact match also rules out a page api_v2 missed (served
 * `static`), which would otherwise compare static with static.
 */
export const TEMPLATES = [
  {
    name: 'category-listing',
    path: '/family-birth-relationships',
    source: 'api_v2',
  },
  // No subcategory index or tables-and-details page is public on either
  // host yet; both checks skip these while they answer 404.
  { name: 'subcategory-index', path: '/youth-and-community', source: 'api_v2' },
  {
    name: 'service-page',
    path: '/family-birth-relationships/register-a-birth',
    source: 'api_v2',
  },
  {
    name: 'start-page',
    path: '/family-birth-relationships/get-birth-certificate/start',
    source: 'api_v2',
  },
  {
    name: 'tables-and-details',
    path: '/pensions-and-gratuities/calculate-your-pension/about-government-pensions',
    source: 'api_v2',
  },
  {
    // Self-rendered (.tsx) page: must still render from static.
    name: 'self-rendered',
    path: '/health-and-emergency-services/stormready/checklist',
    source: 'static',
  },
]
