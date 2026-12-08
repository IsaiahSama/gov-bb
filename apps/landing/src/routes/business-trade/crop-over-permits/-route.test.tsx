// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ComponentType } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { PERMITS } from './-lib/permits'
// Type-only, so the route loads after the mocks below are in place.
import type * as FormRouteModule from './form'
import type * as RouterModule from '@tanstack/react-router'

// #3209: the route must read the permits through its loader and hand them to
// the form, or an edit in editor_v2 never reaches the page.
const { getCropOverPermits } = vi.hoisted(() => ({
  getCropOverPermits: vi.fn(),
}))
vi.mock('./-lib/permit-details', () => ({ getCropOverPermits }))
vi.mock('@/lib/analytics', () => ({ trackEvent: vi.fn() }))
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof RouterModule>()),
  useNavigate: () => vi.fn(),
  useRouterState: () => '/business-trade/crop-over-permits/form',
}))

const EDITED = PERMITS.map((p) =>
  p.id === 'venue' ? { ...p, name: 'Beach and park permit' } : p,
)

let Route: typeof FormRouteModule.Route
beforeAll(async () => {
  ;({ Route } = await import('./form'))
}, 60_000)

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('/business-trade/crop-over-permits/form', () => {
  it('loads the permits from the server function', async () => {
    getCropOverPermits.mockResolvedValue(EDITED)
    const loader = Route.options.loader as unknown as () => Promise<unknown>
    expect(await loader()).toBe(EDITED)
    expect(getCropOverPermits).toHaveBeenCalledTimes(1)
  })

  it('uses the in-code permits when the server function call fails', async () => {
    getCropOverPermits.mockRejectedValue(new Error('offline'))
    const loader = Route.options.loader as unknown as () => Promise<unknown>
    expect(await loader()).toBe(PERMITS)
  })

  it('shows the loaded permits', async () => {
    vi.spyOn(Route, 'useLoaderData').mockReturnValue(EDITED as never)
    window.scrollTo = vi.fn()
    // The router plugin splits the component out: load it first.
    const Page = Route.options.component as ComponentType & {
      preload?: () => Promise<void>
    }
    await Page.preload?.()
    render(<Page />)
    await screen.findByRole('radio', { name: /A fete or party/ })

    const choose = (name: RegExp) =>
      fireEvent.click(screen.getByRole('radio', { name }))
    const press = (name: string) =>
      fireEvent.click(screen.getByRole('button', { name }))
    choose(/A fete or party/)
    press('Continue')
    choose(/A beach or park/)
    press('Continue')
    choose(/Over 1,000/)
    press('Continue')
    press('Show my permits')

    expect(
      screen.getByRole('link', { name: 'Beach and park permit' }),
    ).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Venue permit' })).toBeNull()
  })
})
