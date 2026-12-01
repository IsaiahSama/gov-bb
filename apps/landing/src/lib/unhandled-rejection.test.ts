import { CancelledError } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { onUnhandledRejection } from './unhandled-rejection'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('onUnhandledRejection', () => {
  it('logs the reason as an error', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const reason = new Error('boom')

    onUnhandledRejection(reason)

    expect(error).toHaveBeenCalledWith('unhandled rejection:', reason)
  })

  // The per-request QueryClient.clear() cancels reads still in flight with a
  // silent CancelledError (#3858). That is the request ending, not a fault,
  // but a read dropped like this still called api_v2, so it stays visible.
  it('warns, not errors, on a silent CancelledError', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const reason = new CancelledError({ silent: true })

    onUnhandledRejection(reason)

    expect(error).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith(
      'query cancelled with the request:',
      reason,
    )
  })

  it('logs a CancelledError that is not silent', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const reason = new CancelledError()

    onUnhandledRejection(reason)

    expect(error).toHaveBeenCalledWith('unhandled rejection:', reason)
  })
})
