/**
 * The hurricane terms the shelter guidance page explains (#3207), from the
 * 2026 Emergency Shelter Booklet. `order` keeps the booklet's order, which
 * goes from a tropical wave to a hurricane, not A to Z.
 */

import type { SeedCollection } from "./collections";

export const HURRICANE_TERMS: SeedCollection = {
  key: "hurricane-terms",
  title: "Hurricane terms",
  record_key: "key",
  schema: {
    fields: [
      { key: "key", label: "Key", type: "slug" },
      { key: "term", label: "Term", type: "text" },
      { key: "definition", label: "Definition", type: "text" },
      { key: "order", label: "Order", type: "number" },
    ],
  },
  records: [
    {
      key: "tropical-wave",
      term: "Tropical wave",
      definition:
        "A bend in the normally straight flow of surface air in the tropics, with showers and thunderstorms. Can develop into a tropical cyclone.",
      order: 1,
    },
    {
      key: "tropical-depression",
      term: "Tropical depression",
      definition:
        "A tropical cyclone with maximum sustained winds below 39 mph.",
      order: 2,
    },
    {
      key: "tropical-storm",
      term: "Tropical storm",
      definition: "A tropical cyclone with winds of 39–73 mph.",
      order: 3,
    },
    {
      key: "tropical-storm-watch",
      term: "Tropical storm watch",
      definition: "Tropical storm conditions are possible within 48 hours.",
      order: 4,
    },
    {
      key: "tropical-storm-warning",
      term: "Tropical storm warning",
      definition: "Tropical storm conditions are expected within 36 hours.",
      order: 5,
    },
    {
      key: "hurricane",
      term: "Hurricane",
      definition: "A tropical cyclone with winds of 74 mph or more.",
      order: 6,
    },
    {
      key: "hurricane-watch",
      term: "Hurricane watch",
      definition: "Hurricane conditions are possible within 48 hours.",
      order: 7,
    },
    {
      key: "hurricane-warning",
      term: "Hurricane warning",
      definition:
        "Hurricane conditions are expected to make landfall within 36 hours.",
      order: 8,
    },
    {
      key: "all-clear",
      term: "All clear",
      definition:
        "The storm or hurricane has left the area, but you should still be cautious.",
      order: 9,
    },
    {
      key: "storm-surge",
      term: "Storm surge",
      definition:
        "The dome of water that builds up as a hurricane moves over the sea. When it comes ashore it causes flooding — usually a hurricane's biggest killer.",
      order: 10,
    },
    {
      key: "eye",
      term: "Eye",
      definition:
        "The low-pressure centre of a hurricane. Winds are normally calm and the sky can clear. Do not be fooled — the worst part comes after the eye passes and the winds blow from the opposite direction.",
      order: 11,
    },
    {
      key: "eye-wall",
      term: "Eye wall",
      definition:
        "The ring of thunderstorms that surrounds the eye. The heaviest rain, strongest winds and worst turbulence are normally here.",
      order: 12,
    },
  ],
};
