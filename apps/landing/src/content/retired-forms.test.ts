import { describe, expect, it } from 'vitest'
import { findPage, isDigitalService } from './registry'
import { search } from '../lib/search'

// These five online forms were switched off for good (Kelly, 3 Dec 2026), so
// their pages tell people how to apply without one (#4011).
const RETIRED = [
  'travel-id-citizenship/post-office-redirection-individual',
  'travel-id-citizenship/post-office-redirection-business',
  'travel-id-citizenship/post-office-redirection-deceased',
  'work-employment/apply-for-conductor-licence',
  'work-employment/register-summer-camp',
]

// Wording that only made sense beside an online form.
const ONLINE_ONLY = [
  /online form/i,
  /form online/i,
  /apply online/i,
  /tell the post office online/i,
  /register .* online/i,
  /confirmation email/i,
  /reference number/i,
  /use (this|the) service/i,
  /there are 2 ways/i,
  // What the site showed while the online option was hidden.
  /there is 1 way/i,
  /1 way to/i,
  /data-start-link/,
]

describe.each(RETIRED)('%s, whose form is retired (#4011)', (url) => {
  const page = () => {
    const found = findPage(url)
    if (!found) throw new Error(`no page at ${url}`)
    return found
  }

  it('has no form, so it is an information service', () => {
    expect(page().frontmatter.form_id).toBeUndefined()
    expect(isDigitalService(page())).toBe(false)
  })

  it('has no /start step', () => {
    expect(findPage(`${url}/start`)).toBeUndefined()
  })

  // The description is shown in search results and listings too.
  it.each(ONLINE_ONLY)('never says %s', (pattern) => {
    expect(`${page().frontmatter.description}\n${page().body}`).not.toMatch(
      pattern,
    )
  })

  it('is still found by searching for its title', () => {
    const hrefs = search(page().frontmatter.title).map(({ href }) => href)
    expect(hrefs).toContain(`/${url}`)
  })
})

// The four still have a way to apply; only the summer camp waits for May.
describe.each(RETIRED.filter((url) => !url.endsWith('summer-camp')))(
  '%s (#4011)',
  (url) => {
    it('says how to apply on paper or in person', () => {
      expect(findPage(url)!.body).toMatch(/paper|in person/i)
    })
  },
)

describe('Register for a summer camp (#4011)', () => {
  const body = () => findPage('work-employment/register-summer-camp')!.body

  it('says registration opens in May 2027, and in May each year', () => {
    expect(body()).toMatch(/May 2027/)
    expect(body()).toMatch(/May each year/)
  })

  // The new summer camps service decides how to register; until it is built
  // the page says only when registration opens.
  it('does not say how to register', () => {
    expect(body()).not.toMatch(/^## (How to register|After you register)/m)
    expect(body()).not.toMatch(/when you register/i)
  })

  it('gives no 2026 date', () => {
    expect(body()).not.toMatch(/2026/)
  })
})
