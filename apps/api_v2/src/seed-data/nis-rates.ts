import type { SeedCollection } from "./collections";

/**
 * The rates the NIS coverage calculator for self-employed workers works from
 * (#4072): landing's `NIS` in
 * `national-insurance-for-self-employed-workers/-lib/compute.ts`, one record
 * per rate. A record's key is the rate's name there in lowercase with
 * hyphens, and landing reads its `value`. A record that is missing, or whose
 * value isn't a number above 0, falls back to landing's in-code value. The
 * figures are the prototype's, still to be confirmed by the NIS
 * Self-Employed Unit. Rates are shares (0.1725 is 17.25%); amounts are BDS$.
 */
export const NIS_RATES: SeedCollection = {
  key: "nis-rates",
  title: "NIS self-employed coverage rates",
  record_key: "key",
  schema: {
    fields: [
      { key: "key", label: "Key", type: "slug" },
      { key: "label", label: "What it is", type: "text" },
      { key: "value", label: "Value", type: "number" },
    ],
  },
  records: [
    {
      key: "se-rate",
      label: "Self-employed contribution rate, including RNR (a share)",
      value: 0.1725,
    },
    {
      key: "max-monthly-insurable",
      label: "Most NIS can insure a month (BDS$)",
      value: 5360,
    },
    {
      key: "min-annual-contribution",
      label:
        "Least a year of contributions must add up to (BDS$). The minimum monthly amount is this over 12.",
      value: 1200,
    },
    {
      key: "sickness-rate",
      label: "Sickness benefit, as a share of insurable earnings",
      value: 2 / 3,
    },
    {
      key: "maternity-rate",
      label: "Maternity benefit, as a share of insurable earnings",
      value: 1,
    },
    {
      key: "paternity-rate",
      label: "Paternity benefit, as a share of insurable earnings",
      value: 1,
    },
    {
      key: "invalidity-rate",
      label:
        "Invalidity, pension and survivors' benefit, as a share of insurable earnings",
      value: 0.4,
    },
    {
      key: "invalidity-min-weekly",
      label: "Least invalidity pension a week (BDS$)",
      value: 254,
    },
    { key: "funeral-grant", label: "Funeral grant (BDS$)", value: 2220 },
    {
      key: "child-grant",
      label: "Survivors' grant per child (BDS$)",
      value: 1280,
    },
    {
      key: "sickness-max-weeks",
      label: "Most weeks sickness benefit is paid",
      value: 26,
    },
    {
      key: "paternity-weeks",
      label: "Weeks of paternity benefit",
      value: 3,
    },
    { key: "pensionable-age", label: "Pensionable age", value: 67 },
    {
      key: "moderate-floor",
      label: "Middle amount to compare: least a month (BDS$)",
      value: 150,
    },
    {
      key: "moderate-share",
      label:
        "Middle amount to compare: share of monthly earnings, up to the most NIS can insure",
      value: 0.1,
    },
    {
      key: "stronger-floor",
      label: "Highest amount to compare: least a month (BDS$)",
      value: 225,
    },
    {
      key: "stronger-share",
      label: "Highest amount to compare: share of monthly earnings",
      value: 0.15,
    },
  ],
};
