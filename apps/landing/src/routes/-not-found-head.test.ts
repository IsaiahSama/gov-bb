import { beforeAll, describe, expect, it } from 'vitest'

// #4020: a page that isn't found must not carry the homepage's title, which is
// what the browser tab, history and a screen reader announce first.
type Match = { status: string; _notFound?: boolean }
type Head = (args: unknown) => { meta?: Array<Record<string, unknown>> }
let rootHead: Head

beforeAll(async () => {
  // Importing __root pulls the whole route and content graph.
  const { Route } = await import('./__root')
  rootHead = Route.options.head as unknown as Head
}, 60_000)

const titleOf = (matches: Match[]) =>
  rootHead({ matches }).meta?.filter((tag) => 'title' in tag)

const SITE = [{ title: 'Government Services | Government of Barbados' }]
const NOT_FOUND = [{ title: 'Page not found | Government of Barbados' }]

describe('root title (#4020)', () => {
  it('is the site title when every match loaded', () => {
    expect(
      titleOf([{ status: 'success' }, { status: 'success', _notFound: false }]),
    ).toEqual(SITE)
  })

  // The shape the router gives a 404 today: the root is the only route with a
  // notFoundComponent, so it is the boundary, marked `_notFound` while its
  // status stays 'success'.
  it('says the page was not found when the root is the not-found boundary', () => {
    expect(
      titleOf([
        { status: 'success', _notFound: true },
        { status: 'success', _notFound: false },
      ]),
    ).toEqual(NOT_FOUND)
  })

  it('says the page was not found when a deeper route is the boundary', () => {
    expect(titleOf([{ status: 'success' }, { status: 'notFound' }])).toEqual(
      NOT_FOUND,
    )
  })
})
