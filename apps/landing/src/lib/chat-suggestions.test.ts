import { describe, expect, it, vi } from 'vitest'
import {
  publicChatSuggestions,
  readServedChatSuggestions,
  readServedServices,
  servedChatSuggestions,
} from './chat-suggestions'

const v2Mocks = vi.hoisted(() => ({
  getApiV2Page: vi.fn(),
}))
vi.mock('./api-v2-page', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...v2Mocks,
}))

const BIRTH = '/family-birth-relationships/get-birth-certificate'
const FINANCIAL = '/money-financial-support/apply-financial-assistance'
const TEXTBOOK = '/money-financial-support/get-a-primary-school-textbook-grant'
const MAIL = '/travel-id-citizenship/post-office-redirection-individual'
const NOTARISED = '/travel-id-citizenship/get-a-document-notarised'

describe('publicChatSuggestions', () => {
  it('returns the first three public curated questions', () => {
    expect(publicChatSuggestions(new Map())).toEqual([
      'How do I get a birth certificate?',
      'What financial assistance is available?',
      'How do I get a primary school textbook grant?',
    ])
  })

  it('replaces a disabled service with the next public suggestion', () => {
    expect(
      publicChatSuggestions(new Map([['get-birth-certificate', 'preview']])),
    ).toEqual([
      'What financial assistance is available?',
      'How do I get a primary school textbook grant?',
      'How do I get a document notarised?',
    ])
  })
})

describe('servedChatSuggestions', () => {
  it('drops a target api_v2 does not serve and fills in the next', () => {
    expect(
      servedChatSuggestions(new Set([FINANCIAL, TEXTBOOK, NOTARISED])),
    ).toEqual([
      'What financial assistance is available?',
      'How do I get a primary school textbook grant?',
      'How do I get a document notarised?',
    ])
  })

  it('returns the first three when api_v2 serves every target', () => {
    expect(
      servedChatSuggestions(new Set([BIRTH, FINANCIAL, TEXTBOOK, NOTARISED])),
    ).toEqual([
      'How do I get a birth certificate?',
      'What financial assistance is available?',
      'How do I get a primary school textbook grant?',
    ])
  })

  // Mail redirection's online form is being retired (#4011), so the homepage
  // does not suggest asking about it (#4015). Each check leaves the mail page
  // as the only other one shown, so a mail question anywhere in the list, in
  // any wording, would appear.
  it('never suggests asking about mail redirection', () => {
    expect(servedChatSuggestions(new Set([MAIL]))).toEqual([])
    expect(
      publicChatSuggestions(
        new Map([
          ['get-birth-certificate', 'preview'],
          ['apply-financial-assistance', 'preview'],
          ['get-a-primary-school-textbook-grant', 'preview'],
        ]),
      ),
    ).toEqual(['How do I get a document notarised?'])
  })

  it('returns none when api_v2 serves nothing', () => {
    expect(servedChatSuggestions(new Set())).toEqual([])
  })
})

describe('readServedChatSuggestions', () => {
  it.each([
    { kind: 'miss', reason: 'not_found', cacheControl: null },
    { kind: 'miss', reason: 'status' },
  ])(
    'counts a page, redirect or compile miss as served, not a $reason miss',
    async (miss) => {
      v2Mocks.getApiV2Page.mockClear()
      const results: Record<string, unknown> = {
        [BIRTH]: miss,
        [FINANCIAL]: { kind: 'page', page: {}, cacheControl: null },
        [TEXTBOOK]: { kind: 'redirect', to: '/x', cacheControl: null },
        [NOTARISED]: { kind: 'miss', reason: 'compile', cacheControl: null },
      }
      v2Mocks.getApiV2Page.mockImplementation(
        async ({ data }: { data: string }) => results[data],
      )

      expect(await readServedChatSuggestions()).toEqual([
        'What financial assistance is available?',
        'How do I get a primary school textbook grant?',
        'How do I get a document notarised?',
      ])
      expect(v2Mocks.getApiV2Page).toHaveBeenCalledTimes(4)
      for (const url of Object.keys(results)) {
        expect(v2Mocks.getApiV2Page).toHaveBeenCalledWith({ data: url })
      }
    },
  )
})

describe('readServedServices', () => {
  it('keeps the services api_v2 serves, in the order asked, by the same rule', async () => {
    const results: Record<string, unknown> = {
      [BIRTH]: { kind: 'miss', reason: 'not_found', cacheControl: null },
      [FINANCIAL]: { kind: 'miss', reason: 'compile', cacheControl: null },
      [MAIL]: { kind: 'page', page: {}, cacheControl: null },
    }
    v2Mocks.getApiV2Page.mockImplementation(
      async ({ data }: { data: string }) => results[data],
    )

    expect(
      await readServedServices([
        'post-office-redirection-individual',
        'get-birth-certificate',
        'apply-financial-assistance',
        'no-such-service',
      ]),
    ).toEqual([
      'post-office-redirection-individual',
      'apply-financial-assistance',
    ])
  })
})
