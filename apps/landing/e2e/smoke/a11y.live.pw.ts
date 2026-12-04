import { expect, test } from '@playwright/test'
import { a11yProblems } from './a11y'
import { pagesToCheck, readSmokeEnv, startChains } from './api-v2-smoke'

// #3145: an axe scan of every page the smoke visits: the catalog pages and
// the start steps their Start links lead through. Their markdown comes from
// the database at request time, so no PR review sees it.
test('landing pages have no serious or critical a11y violations', async ({
  page,
}) => {
  const env = readSmokeEnv(process.env)
  const chains = await startChains(env.apiV2)
  const urls = new Set([
    ...(await pagesToCheck(env.apiV2)),
    ...chains.flatMap((chain) => chain.path),
  ])
  const problems: string[] = []
  const notScanned: string[] = []
  for (const url of urls) {
    const found = await a11yProblems(page, env.landing, url)
    if (found) problems.push(...found)
    else notScanned.push(url)
  }
  console.log(
    `scanned ${urls.size - notScanned.length} pages, ${problems.length} violations`,
  )
  if (notScanned.length)
    console.log(`404, so not scanned: ${notScanned.join(', ')}`)
  expect(urls.size - notScanned.length).toBeGreaterThan(0)
  expect(problems).toEqual([])
})
