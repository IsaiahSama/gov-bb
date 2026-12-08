import { beforeAll, describe, expect, it, vi } from 'vitest'
import type * as RatesModule from './-lib/rates'
import type * as FormRouteModule from './form'

const getSeveranceRates = vi.hoisted(() => vi.fn())

vi.mock('./-lib/rates', async (importOriginal) => ({
  ...(await importOriginal<typeof RatesModule>()),
  getSeveranceRates,
}))

let Route: typeof FormRouteModule.Route
beforeAll(async () => {
  ;({ Route } = await import('./form'))
}, 60_000)

describe('severance calculator route', () => {
  it('reads the rates on every load', async () => {
    const loader = Route.options.loader as () => Promise<unknown>
    getSeveranceRates
      .mockResolvedValueOnce('first')
      .mockResolvedValueOnce('second')
    await expect(loader()).resolves.toBe('first')
    await expect(loader()).resolves.toBe('second')
    expect(getSeveranceRates).toHaveBeenCalledTimes(2)
  })
})
