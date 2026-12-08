import type { SeedCollection } from "./collections";

/** One rate: its record key, what it is, and its value. */
const rate = (key: string, label: string, value: number) => ({
  key,
  label,
  value,
});

/** A year's insurable earnings ceiling: a weekly and a monthly record. */
const ceiling = (year: number, weekly: number, monthly: number) => [
  rate(
    `insurable-ceiling-${year}-weekly`,
    `Insurable earnings ceiling ${year}, weekly`,
    weekly,
  ),
  rate(
    `insurable-ceiling-${year}-monthly`,
    `Insurable earnings ceiling ${year}, monthly`,
    monthly,
  ),
];

/**
 * The severance pay calculator's rates (#4070): one record per rate, keyed by
 * what landing reads it as, with a label for editors and a `number` value.
 * Landing calculates with them (calculate-severance-pay/-lib/compute.ts) and
 * uses its in-code value for any record that is missing or not a positive
 * number. Its rates.test.ts checks these records equal that in-code data.
 */
export const SEVERANCE_RATES: SeedCollection = {
  key: "severance-rates",
  title: "Severance pay calculator rates",
  record_key: "key",
  schema: {
    fields: [
      { key: "key", label: "Key", type: "slug" },
      { key: "label", label: "Label", type: "text" },
      { key: "value", label: "Value", type: "number" },
    ],
  },
  records: [
    rate("max-years-counted", "Most years of service counted", 33),
    rate("tier-1-last-year", "Last year of service in tier 1", 10),
    rate("tier-2-last-year", "Last year of service in tier 2", 20),
    rate("tier-1-weeks-per-year", "Weeks of pay per year in tier 1", 2.5),
    rate("tier-2-weeks-per-year", "Weeks of pay per year in tier 2", 3),
    rate("tier-3-weeks-per-year", "Weeks of pay per year in tier 3", 3.5),
    ...ceiling(2026, 1238, 5360),
    ...ceiling(2025, 1219, 5280),
    ...ceiling(2024, 1201, 5200),
    ...ceiling(2023, 1182, 5120),
    ...ceiling(2022, 1126, 4880),
    ...ceiling(2021, 1128, 4880),
    ...ceiling(2020, 1128, 4880),
    ...ceiling(2019, 1112, 4820),
    ...ceiling(2018, 1073, 4650),
    ...ceiling(2017, 1073, 4650),
    ...ceiling(2016, 1060, 4360),
    ...ceiling(2015, 1060, 4360),
  ],
};
