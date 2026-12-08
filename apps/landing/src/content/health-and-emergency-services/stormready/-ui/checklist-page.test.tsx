/**
 * @vitest-environment jsdom
 */
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { findPage } from '@/content/registry'
import { STORMREADY_CHECKLIST } from '../-data/stormready-checklist'
import type { ChecklistSection } from '../-data/stormready-checklist'
import StormReadyChecklist, { loader } from '../checklist'
import { StormReadyChecklistPage } from './checklist-page'

const STORAGE_KEY = 'stormready-checklist-v1'

const SECTIONS: ChecklistSection[] = [
  {
    id: 'water',
    title: 'Water from api_v2',
    items: [
      { id: 'w1', label: 'Drinking water' },
      { id: 'w9', label: 'A new item' },
    ],
  },
]

const checked = () =>
  screen
    .getAllByRole('checkbox')
    .filter((box) => (box as HTMLInputElement).checked)
    .map((box) => box.id)

// An in-memory store: Node 25+ defines its own `localStorage`, which is
// undefined without --localstorage-file and hides jsdom's.
let saved: Map<string, string>
beforeEach(() => {
  saved = new Map()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
  })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('StormReadyChecklistPage', () => {
  it('shows the in-code checklist without sections', () => {
    render(<StormReadyChecklistPage />)
    expect(screen.getAllByRole('checkbox').map((box) => box.id)).toEqual(
      STORMREADY_CHECKLIST.flatMap((section) =>
        section.items.map((item) => item.id),
      ),
    )
  })

  it('shows the sections it is given', () => {
    render(<StormReadyChecklistPage sections={SECTIONS} />)
    expect(
      screen.getByRole('heading', { name: 'Water from api_v2' }),
    ).toBeTruthy()
    expect(screen.getAllByRole('checkbox').map((box) => box.id)).toEqual([
      'w1',
      'w9',
    ])
    expect(screen.getByText('0 of 2 items')).toBeTruthy()
  })

  it("applies a visitor's saved ticks by item id, counting only items on the list", () => {
    saved.set(STORAGE_KEY, JSON.stringify({ w1: true, f2: true, gone: true }))
    render(<StormReadyChecklistPage sections={SECTIONS} />)
    expect(checked()).toEqual(['w1'])
    expect(screen.getByText('1 of 2 items')).toBeTruthy()
  })
})

describe('the checklist content page', () => {
  it('is registered with its loader, which the catch-all runs', () => {
    expect(
      findPage('health-and-emergency-services/stormready/checklist')?.loader,
    ).toBe(loader)
  })

  it("passes the loader's sections to the page", () => {
    render(<StormReadyChecklist data={SECTIONS} />)
    expect(
      screen.getByRole('heading', { name: 'Water from api_v2' }),
    ).toBeTruthy()
  })

  it('shows the in-code checklist without data', () => {
    render(<StormReadyChecklist />)
    expect(screen.getAllByRole('checkbox')).toHaveLength(
      STORMREADY_CHECKLIST.flatMap((section) => section.items).length,
    )
  })
})
