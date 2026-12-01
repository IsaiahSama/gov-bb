import { CancelledError } from '@tanstack/react-query'

/**
 * Landing's server keeps serving after an unhandled rejection (#3860). Node's
 * default exits the process, so one stray promise from one request failed the
 * next request too (#3858). Each request is independent, so logging it is
 * enough. No alert reads this line yet: #3364 matches only api_v2_fallback.
 *
 * A silent CancelledError is the per-request QueryClient.clear() cancelling a
 * read still in flight when the request ended. That is not a fault, so it is a
 * warning, but it stays visible: the dropped read still called api_v2, and
 * this line is how #3858 was found.
 */
export function onUnhandledRejection(reason: unknown): void {
  if (reason instanceof CancelledError && reason.silent) {
    console.warn('query cancelled with the request:', reason)
    return
  }
  console.error('unhandled rejection:', reason)
}
