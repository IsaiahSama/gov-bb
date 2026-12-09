import type { FeatureMeta } from '@/content/feature-meta'

/**
 * Service-level metadata — discoverability only. See feature-meta.ts (no UI
 * imports here, so the title and description are copied from the page's
 * `-ui/checklist-page.tsx`; `-route.test.tsx` keeps them equal).
 */
export const META = {
  url: 'health-and-emergency-services/stormready/checklist',
  title: 'Household preparation checklist',
  description:
    'Tick off water, food, documents, first aid, communication and pre-storm tasks to make sure your household is ready for a hurricane. Save your progress or print a copy.',
  category: 'health-and-emergency-services',
  keywords: [
    'hurricane',
    'storm',
    'StormReady',
    'checklist',
    'emergency supplies',
    'preparedness',
  ],
  visibility: 'public',
} satisfies FeatureMeta
