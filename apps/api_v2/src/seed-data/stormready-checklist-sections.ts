/**
 * The sections of the StormReady household checklist (#4081), from landing's
 * in-code `STORMREADY_CHECKLIST`. `order` is the order they show in; a
 * `hint` shows beneath the section heading. Items name their section by
 * its key (`stormready-checklist-items`).
 */

import type { SeedCollection } from "./collections";

export const STORMREADY_CHECKLIST_SECTIONS: SeedCollection = {
  key: "stormready-checklist-sections",
  title: "StormReady checklist sections",
  record_key: "key",
  schema: {
    fields: [
      { key: "key", label: "Key", type: "slug" },
      { key: "title", label: "Title", type: "text" },
      { key: "hint", label: "Hint", type: "text" },
      { key: "order", label: "Order", type: "number" },
    ],
  },
  records: [
    {
      key: "water",
      title: "Water",
      hint: "After the storm, do not drink tap water until BWA says it is safe. Boil all drinking water for at least 1 minute.",
      order: 1,
    },
    {
      key: "food",
      title: "Food",
      order: 2,
    },
    {
      key: "documents",
      title: "Important documents",
      hint: "Keep these in a waterproof bag or container.",
      order: 3,
    },
    {
      key: "health",
      title: "Health and first aid",
      order: 4,
    },
    {
      key: "communication",
      title: "Communication",
      order: 5,
    },
    {
      key: "shelter",
      title: "Shelter, tools, and safety",
      order: 6,
    },
    {
      key: "before",
      title: "Before the storm hits",
      order: 7,
    },
  ],
};
