import type { SeedCollection } from "./collections";

/**
 * The Government pension calculator's rates and thresholds (#4071, ADR 0140):
 * one record per rate, its `value` a number. Landing's calculator
 * (`calculate-your-pension/-lib/rates.ts`) reads them at request time and
 * keeps the same values in code as its fallback; a test there keeps the two
 * equal.
 */
export const PENSION_RATES: SeedCollection = {
  key: "pension-rates",
  title: "Pension calculator rates",
  record_key: "key",
  schema: {
    fields: [
      { key: "key", label: "Key", type: "slug" },
      { key: "label", label: "Label", type: "text" },
      { key: "value", label: "Value", type: "number" },
    ],
  },
  records: [
    {
      key: "max-pensionable-months",
      label:
        "Most months of pensionable service that count. The full annual pension is the months served divided by this number, times the last annual salary.",
      value: 600,
    },
    {
      key: "service-warning-months",
      label:
        "Months of pensionable service below which the calculator warns that there may be no pension",
      value: 120,
    },
    {
      key: "reduced-pension-fraction",
      label:
        "Share of the full pension paid as the reduced pension, as a decimal (0.75 is 75%). The rest is converted into the gratuity.",
      value: 0.75,
    },
    {
      key: "gratuity-multiplier",
      label:
        "The gratuity is the share of the annual pension given up, times this number",
      value: 12.5,
    },
  ],
};
