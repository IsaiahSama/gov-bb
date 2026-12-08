import { createFileRoute, redirect } from '@tanstack/react-router'

// The What's changing page was out of date and has been removed; its address
// goes to the homepage, as decided on #4017. This route is matched before the
// `$` catch-all, so it also overrides any api_v2 page at /whats-changing: to
// put a page back at this address, delete this file.
export const Route = createFileRoute('/whats-changing')({
  beforeLoad: () => {
    // no-store, as for api_v2's redirects in $.tsx: a cached permanent
    // redirect would outlive a later reuse of the address.
    throw redirect({
      to: '/',
      statusCode: 301,
      headers: { 'Cache-Control': 'no-store' },
    })
  },
})
