import { createServer } from 'node:http'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, test } from '@playwright/test'
import { a11yProblems } from './a11y'

// Proves the a11y scan fails when it should (#3145), against a local server
// standing in for landing. Every page has a lang and a title, so only the
// fixture's own markup can trip axe.

const fixtures: Record<string, string> = {
  '/clean': '<h1>Register a birth</h1>',
  '/no-alt': '<h1>Register a birth</h1><img src="/x.png">',
  // color-contrast is a serious WCAG 2 AA violation (#777 on white is 4.48:1).
  '/low-contrast':
    '<h1>Register a birth</h1><p style="color:#777;background:#fff">Apply online</p>',
  // aria-deprecated-role is a minor WCAG violation: reported, not blocking.
  '/minor-only': '<h1>Register a birth</h1><div role="directory">Links</div>',
}

function serve(): Promise<Server> {
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://x').pathname
    const body = fixtures[path]
    const status = path === '/unavailable' ? 503 : body ? 200 : 404
    response.writeHead(status, { 'content-type': 'text/html' })
    response.end(
      `<!doctype html><html lang="en"><head><title>t</title></head><body><main>${body ?? '<h1>Not found</h1>'}</main></body></html>`,
    )
  })
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve(server)),
  )
}

let server: Server
let landing: string

test.use({ navigationTimeout: 5_000 })

test.beforeAll(async () => {
  server = await serve()
  landing = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

test.afterAll(() => {
  server.close()
})

test('passes a clean page', async ({ page }) => {
  expect(await a11yProblems(page, landing, '/clean')).toEqual([])
})

test('fails a critical violation', async ({ page }) => {
  const problems = await a11yProblems(page, landing, '/no-alt')
  expect(problems).toHaveLength(1)
  expect(problems?.[0]).toContain('/no-alt: [critical] image-alt')
})

test('fails a serious violation', async ({ page }) => {
  const problems = await a11yProblems(page, landing, '/low-contrast')
  expect(problems).toHaveLength(1)
  expect(problems?.[0]).toContain('/low-contrast: [serious] color-contrast')
})

test('passes a page with only a minor violation', async ({ page }) => {
  expect(await a11yProblems(page, landing, '/minor-only')).toEqual([])
})

test('does not scan a page that 404s', async ({ page }) => {
  expect(await a11yProblems(page, landing, '/gated/start')).toBeNull()
})

test('fails a page that answers 5xx', async ({ page }) => {
  expect(await a11yProblems(page, landing, '/unavailable')).toEqual([
    '/unavailable: HTTP 503, not scanned',
  ])
})
