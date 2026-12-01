// Post-build guard: fail if the server bundle doesn't register the
// unhandled-rejection listener (#3860).
//
// The listener is a Nitro plugin (src/server/unhandled-rejection.ts), registered
// through `nitro({ plugins })` in vite.config.ts. Unit tests cover the handler,
// not the registration: drop the `plugins` line and they still pass, while the
// server goes back to exiting on the first stray rejection (#3858). So check
// the built bundle Amplify runs.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const SERVER_DIR = '.amplify-hosting/compute/default'
const LISTENER = /process\.on\(\s*["']unhandledRejection["']/

function walk(dir) {
  let files = []
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry)
    files = files.concat(statSync(path).isDirectory() ? walk(path) : [path])
  }
  return files
}

const bundles = walk(SERVER_DIR).filter((f) => f.endsWith('.mjs'))
const registered = bundles.some((f) => LISTENER.test(readFileSync(f, 'utf8')))

if (!registered) {
  console.error(
    `[check-unhandled-rejection-guard] FAIL: no unhandledRejection listener in ${SERVER_DIR}. Is the Nitro plugin still registered in vite.config.ts?`,
  )
  process.exit(1)
}

console.log(
  `[check-unhandled-rejection-guard] OK: the server registers its unhandledRejection listener.`,
)
