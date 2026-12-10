import type { v2 } from "@govtech-bb/form-types";

/**
 * Shared format definitions for the Barbados national-identifier fields —
 * `pattern`, input `mask`, and error `message` in one place so the components
 * can't drift apart (#2073). The identifier-field analogue of
 * `person-name-pattern.ts`.
 *
 * `pattern` is a string because component definitions are serialisable data
 * (the validation runner compiles it). `mask` is the Maskito template (`9` = a
 * digit); identifiers with no fixed-width shape omit it. Error messages follow
 * one phrasing: `Enter a valid <field> (for example, <sample>)`.
 */
export interface IdFormat {
  pattern: string;
  mask?: string;
  error: string;
}

/**
 * The one name for this document across forms and start pages (#2732).
 * "Barbados" because some services are open to non-citizens and accept a
 * passport instead, so the label says which ID it wants. The component label
 * and the pattern error are both built from it, so they can't disagree.
 */
export const NATIONAL_ID_LABEL = "Barbados National Identification (ID) number";

export const NATIONAL_ID_FORMAT: IdFormat = {
  pattern: "^\\d{6}-\\d{4}$",
  mask: "999999-9999",
  error: `Enter a valid ${NATIONAL_ID_LABEL} (for example, 850101-0001)`,
};

export const NATIONAL_INSURANCE_FORMAT: IdFormat = {
  pattern: "^\\d{6}$",
  mask: "999999",
  error: "Enter a valid National Insurance number (for example, 123456)",
};

// A citizen typing `bb17004` or `BB 17004` means the same postcode as
// `BB17004`. Surrounding whitespace is handled by the pattern runner, which
// trims before testing.
export const POSTCODE_FORMAT: IdFormat = {
  pattern: "^[Bb]{2} ?\\d{5}$",
  error: "Enter a valid postcode (for example, BB17004)",
};

// `^\d+$` (one-or-more), not the old `^\d*$` (zero-or-more) which matched the
// empty string on its own — the length gate is a separate rule (#2073).
export const TAMIS_FORMAT: IdFormat = {
  pattern: "^\\d+$",
  error: "Enter a valid TAMIS number (digits only)",
};

/**
 * An identifier's pattern and error as a v2 rule (#61). Its id is v1's key,
 * and `u` is the flag v1's runner always adds.
 */
export const idFormatRule = ({
  pattern,
  error,
}: IdFormat): v2.ValidationRule => ({
  id: "pattern",
  type: "pattern",
  pattern,
  flags: "u",
  message: error,
});
