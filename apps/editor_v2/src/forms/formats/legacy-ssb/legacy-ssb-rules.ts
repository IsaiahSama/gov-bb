import { format } from "date-fns";
import type { ErrorMessage, Rule, RuleName } from "./projection/rules";
import { parseDay } from "../../model/dates";
import { isAuthoredMessage } from "../../model/validation-messages";
import { $installedField } from "../../canvas/field-context";
import { type Setting, type Settings } from "../../canvas/form-nodes";
import { formatMessage } from "../../canvas/preset-settings";
import { kindName } from "../../canvas/readable-ids";

export {
  autoId,
  checkId,
  KEBAB_ID_PATTERN,
  RESERVED_PAGE_IDS,
  resolveIds,
  slug,
  type Resolved,
} from "../../model/identities";

import { isFieldless } from "./projection/rules";

export { isFieldless } from "./projection/rules";

export type { ErrorMessage, Rule, RuleName } from "./projection/rules";

export function rulesFor(kind: string, settings: Settings, _optionCount: number): Rule[] {
  return legacyFieldAdapter($installedField(kind))?.rules(settings) ?? [];
}

const dateText = (value: Setting | undefined) => {
  const day = parseDay(value);

  return day ? format(day, "d MMMM yyyy") : String(value ?? "");
};

export function defaultMessage(
  rule: RuleName,
  ctx: { kind: string; label: string; optionCount: number; value?: Setting },
) {
  const { kind, value } = ctx;
  const own = legacyFieldAdapter($installedField(kind))?.message?.(rule, ctx);

  if (own !== undefined) return own;
  const label = ctx.label.trim() || kindName(kind);
  const question = label.endsWith("?");

  const phrase = (label.replace(/[?:]$/, "").trim() || kindName(kind)).replace(
    /^[A-Z][a-z]/,
    (start) => start[0]!.toLowerCase() + start[1],
  );

  const capital = phrase.charAt(0).toUpperCase() + phrase.slice(1);
  const answer = question ? "Your answer" : capital;
  const date = question ? "The date" : capital;

  switch (rule) {
    case "required": {
      if (question) return `Answer “${label}”`;
      const message = `Enter ${phrase}`;

      return isFieldless(message) ? `Answer “${label}”` : message;
    }

    case "minLength":
      return `${answer} must be ${value} characters or more`;
    case "maxLength":
      return `${answer} must be ${value} characters or less`;
    case "min":
      return `${answer} must be ${value} or more`;
    case "max":
      return `${answer} must be ${value} or less`;
    case "email":
      return "Enter an email address in the correct format, like name@example.com";
    case "phone":
      return "Enter a telephone number, like 246 123 4567";
    case "before":
      return `${date} must be before ${dateText(value)}`;
    case "after":
      return `${date} must be after ${dateText(value)}`;
    case "onOrAfter":
    case "onOrBefore": {
      const range = value && typeof value === "object" && !Array.isArray(value) ? value : undefined;

      if (range?.from && range.to)
        return `${date} must be between ${dateText(range.from)} and ${dateText(range.to)}`;

      return `${date} must be on or ${rule === "onOrAfter" ? "after" : "before"} ${dateText(range?.from ?? range?.to ?? value)}`;
    }

    case "past":
      return `${date} must be in the past`;
    case "pastOrToday":
      return `${date} must be today or in the past`;
    case "future":
      return `${date} must be in the future`;
    case "futureOrToday":
      return `${date} must be today or in the future`;
    case "pattern":
      return (
        formatMessage(String(value ?? ""), answer) ??
        `Enter ${question ? "your answer" : phrase} in the correct format`
      );
    case "minSelection":
      return `Select at least ${value}`;
    case "maxSelection":
      return `Select no more than ${value}`;
    case "fileTypes":
    case "itemMaxSize":
    case "minItems":
    case "maxItems":
      return "Check this file";
  }
}

/** A date range has two rules, but one authored message, stored under onOrAfter. */
export function messagesFor(
  kind: string,
  settings: Settings,
  optionCount: number,
  label: string,
): ErrorMessage[] {
  const errors =
    settings.errors && typeof settings.errors === "object" && !Array.isArray(settings.errors)
      ? settings.errors
      : {};

  return rulesFor(kind, settings, optionCount).map(({ rule, label: ruleLabel, value }) => {
    const range = rule === "onOrAfter" || rule === "onOrBefore";
    const given = errors[range ? "onOrAfter" : rule];
    const pinned = typeof given === "string" && isAuthoredMessage(given);

    const fallback = defaultMessage(rule, {
      kind,
      label: label.trim() || String(settings.name ?? ""),
      optionCount,
      value: range ? settings.dateRange : value,
    });

    return {
      rule,
      label: ruleLabel,
      message: pinned ? given : fallback,
      default: fallback,
      pinned,
    };
  });
}

export {
  DEFAULT_FILE_TYPES,
  FILE_TYPES,
  fileExtensions,
  fileTypesOf,
} from "../../fields/file-upload-file-types";

import { legacyFieldAdapter } from "./legacy-mappings";
