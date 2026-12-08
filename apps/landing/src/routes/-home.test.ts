import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ChatModule from '../lib/chat-suggestions'
// Type-only, so the route loads after the mock below is in place.
import type * as HomeRouteModule from './index'
import { publicChatSuggestions } from '../lib/chat-suggestions'
import { deriveVisibilityOverlay } from '../lib/service-status'
import type { ServiceStatusEntry } from '../lib/service-status'

const chatMocks = vi.hoisted(() => ({
  getServedChatSuggestions: vi.fn(),
  getServedServices: vi.fn(),
}))
vi.mock('../lib/chat-suggestions', async (importOriginal) => ({
  ...(await importOriginal<typeof ChatModule>()),
  ...chatMocks,
}))

let Route: typeof HomeRouteModule.Route
beforeAll(async () => {
  ;({ Route } = await import('./index'))
}, 60_000)

beforeEach(() => {
  chatMocks.getServedChatSuggestions.mockReset()
  chatMocks.getServedServices.mockReset()
})

const serviceStatuses: ServiceStatusEntry[] = [
  ['get-birth-certificate', 'disabled'],
]
const loader = () => Route.options.loader as (a: unknown) => unknown

describe('/ loader chat suggestions and popular searches', () => {
  it('asks api_v2 when it is configured', async () => {
    chatMocks.getServedChatSuggestions.mockResolvedValue(['served'])
    chatMocks.getServedServices.mockResolvedValue(['get-birth-certificate'])
    const result = await loader()({
      context: {
        serviceStatuses,
        categoryTree: { kind: 'found', categories: [] },
      },
    })
    expect(result).toEqual({
      questions: ['served'],
      servedServices: ['get-birth-certificate'],
    })
    expect(chatMocks.getServedServices).toHaveBeenCalledWith({
      data: [
        'get-birth-certificate',
        'post-office-redirection-individual',
        'apply-financial-assistance',
      ],
    })
  })

  it('shows no chips or popular searches when the server function calls fail', async () => {
    chatMocks.getServedChatSuggestions.mockRejectedValue(new Error('offline'))
    chatMocks.getServedServices.mockRejectedValue(new Error('offline'))
    const result = await loader()({
      context: {
        serviceStatuses,
        categoryTree: { kind: 'found', categories: [] },
      },
    })
    expect(result).toEqual({ questions: [], servedServices: [] })
  })

  it('uses the static overlay when api_v2 is unset', async () => {
    const result = await loader()({
      context: { serviceStatuses, categoryTree: { kind: 'disabled' } },
    })
    expect(chatMocks.getServedChatSuggestions).not.toHaveBeenCalled()
    expect(chatMocks.getServedServices).not.toHaveBeenCalled()
    expect(result).toEqual({
      questions: publicChatSuggestions(
        deriveVisibilityOverlay(serviceStatuses),
      ),
    })
  })
})

describe('/ description (#4015)', () => {
  const description = () => {
    const head = Route.options.head as () => {
      meta: Array<{ name?: string; property?: string; content?: string }>
    }
    return head().meta.find(({ name }) => name === 'description')?.content
  }
  const manifest = JSON.parse(
    readFileSync(
      fileURLToPath(new URL('../../public/manifest.json', import.meta.url)),
      'utf8',
    ),
  ) as { description: string }

  // Search engines and link previews show it, so it names only what the site
  // offers today: there is no passport or driving licence service.
  it('promises no service the site does not offer', () => {
    expect(description()).not.toMatch(/passport|driver|licen[cs]e/i)
  })

  it('is the same sentence the web app manifest gives', () => {
    expect(manifest.description).toBe(description())
  })
})
