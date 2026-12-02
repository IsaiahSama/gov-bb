import { durationSince, type DurationUnit } from "./duration-since";
import { durationUntil } from "./duration-until";

// The unit each `transform` keyword counts in. `*Since` count backwards from
// today; `daysUntil` counts forwards to a future date.
const TRANSFORM_UNIT = {
  yearsSince: "years",
  monthsSince: "months",
  daysSince: "days",
  daysUntil: "days",
} as const satisfies Record<string, DurationUnit>;

/**
 * The number a condition's or numeric rule's `transform` (#1020) derives from
 * a date answer: `yearsSince` turns a date of birth into a whole-year age,
 * `daysUntil` a future date into a lead time in days. An invalid or empty date
 * gives NaN, which never matches a condition and fails every bound.
 */
export function deriveDuration(
  date: unknown,
  transform: keyof typeof TRANSFORM_UNIT,
): number {
  const unit = TRANSFORM_UNIT[transform];
  return transform === "daysUntil"
    ? durationUntil(date, unit)
    : durationSince(date, unit);
}
