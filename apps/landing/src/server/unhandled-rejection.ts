import { definePlugin } from 'nitro'
import { onUnhandledRejection } from '../lib/unhandled-rejection'

// Registered in vite.config.ts (`nitro({ plugins })`); the post-build
// check-unhandled-rejection-guard.mjs fails the build if it goes missing.
// Amplify runs this server as a plain Node process, so this listener replaces
// Node's default exit on an unhandled rejection. We did not choose a
// `no-floating-promises` lint instead: the #3858 rejection came from inside
// TanStack Query, so the lint would not have caught it.
export default definePlugin(() => {
  process.on('unhandledRejection', onUnhandledRejection)
})
