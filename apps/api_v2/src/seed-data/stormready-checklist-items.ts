/**
 * The items of the StormReady household checklist (#4081), from landing's
 * in-code `STORMREADY_CHECKLIST`. `section` is the key of the item's
 * section (`stormready-checklist-sections`) and `order` its place in that
 * section.
 *
 * An item's key is the `localStorage` key of a visitor's saved tick:
 * changing it loses that tick, so add a new item rather than rename one.
 */

import type { SeedCollection } from "./collections";

export const STORMREADY_CHECKLIST_ITEMS: SeedCollection = {
  key: "stormready-checklist-items",
  title: "StormReady checklist items",
  record_key: "key",
  schema: {
    fields: [
      { key: "key", label: "Key", type: "slug" },
      { key: "label", label: "Label", type: "text" },
      { key: "section", label: "Section", type: "slug" },
      { key: "order", label: "Order", type: "number" },
    ],
  },
  records: [
    {
      key: "w1",
      label: "At least 3 gallons of drinking water per person, for 3 days",
      section: "water",
      order: 1,
    },
    {
      key: "w2",
      label: "1 gallon of water per pet per day",
      section: "water",
      order: 2,
    },
    {
      key: "w3",
      label: "Filled bathtubs and large buckets before the storm (BWA advice)",
      section: "water",
      order: 3,
    },
    {
      key: "w4",
      label: "Water purification tablets or bleach (for emergencies)",
      section: "water",
      order: 4,
    },
    {
      key: "f1",
      label:
        "At least 3 days of non-perishable food (tinned goods, dry crackers, peanut butter)",
      section: "food",
      order: 1,
    },
    {
      key: "f2",
      label: "Manual can opener",
      section: "food",
      order: 2,
    },
    {
      key: "f3",
      label: "Disposable plates, cups, and forks",
      section: "food",
      order: 3,
    },
    {
      key: "f4",
      label: "Baby formula and food (if you have an infant)",
      section: "food",
      order: 4,
    },
    {
      key: "d1",
      label: "National ID card or passport",
      section: "documents",
      order: 1,
    },
    {
      key: "d2",
      label: "Insurance documents (home, health, vehicle)",
      section: "documents",
      order: 2,
    },
    {
      key: "d3",
      label: "Birth certificates for everyone in your household",
      section: "documents",
      order: 3,
    },
    {
      key: "d4",
      label: "Prescription details and medical records",
      section: "documents",
      order: 4,
    },
    {
      key: "d5",
      label: "Cash in small bills (ATMs may not work after the storm)",
      section: "documents",
      order: 5,
    },
    {
      key: "h1",
      label: "First aid kit (plasters, bandages, antiseptic)",
      section: "health",
      order: 1,
    },
    {
      key: "h2",
      label: "7-day supply of prescription medicines",
      section: "health",
      order: 2,
    },
    {
      key: "h3",
      label: "Hearing aids with spare batteries",
      section: "health",
      order: 3,
    },
    {
      key: "h4",
      label: "Glasses or contact lenses with enough solution",
      section: "health",
      order: 4,
    },
    {
      key: "h5",
      label: "Nappies, wipes, and formula (if you have a baby)",
      section: "health",
      order: 5,
    },
    {
      key: "h6",
      label: "Hand sanitiser and face masks",
      section: "health",
      order: 6,
    },
    {
      key: "c1",
      label: "Battery-powered or wind-up radio (to hear DEM updates)",
      section: "communication",
      order: 1,
    },
    {
      key: "c2",
      label: "Fully charged mobile phone and portable power bank",
      section: "communication",
      order: 2,
    },
    {
      key: "c3",
      label: "Emergency contact list written on paper (not just on your phone)",
      section: "communication",
      order: 3,
    },
    {
      key: "c4",
      label: "Whistle to signal for help if you get trapped",
      section: "communication",
      order: 4,
    },
    {
      key: "s1",
      label: "Torches with spare batteries",
      section: "shelter",
      order: 1,
    },
    {
      key: "s2",
      label: "Candles and waterproof matches or a lighter",
      section: "shelter",
      order: 2,
    },
    {
      key: "s3",
      label: "Sturdy shoes or boots for every family member",
      section: "shelter",
      order: 3,
    },
    {
      key: "s4",
      label: "Rain gear (waterproof jackets or ponchos)",
      section: "shelter",
      order: 4,
    },
    {
      key: "s5",
      label: "Bedding or sleeping bag for each person",
      section: "shelter",
      order: 5,
    },
    {
      key: "s6",
      label: "Change of clothes for 3 days",
      section: "shelter",
      order: 6,
    },
    {
      key: "s7",
      label: "Tools to turn off gas and water at the mains",
      section: "shelter",
      order: 7,
    },
    {
      key: "s8",
      label: "Heavy-duty rubbish bags",
      section: "shelter",
      order: 8,
    },
    {
      key: "b1",
      label: "Board up or shutter windows and glass doors",
      section: "before",
      order: 1,
    },
    {
      key: "b2",
      label: "Bring in outdoor furniture, plants, and loose items",
      section: "before",
      order: 2,
    },
    {
      key: "b3",
      label: "Topped up vehicle with petrol",
      section: "before",
      order: 3,
    },
    {
      key: "b4",
      label: "Charged all devices (phones, tablets, power banks)",
      section: "before",
      order: 4,
    },
    {
      key: "b5",
      label: "Let friends or family know your shelter plan",
      section: "before",
      order: 5,
    },
    {
      key: "b6",
      label: "Arranged help for any elderly or disabled neighbours",
      section: "before",
      order: 6,
    },
    {
      key: "b7",
      label: "Made a plan for your pets",
      section: "before",
      order: 7,
    },
  ],
};
