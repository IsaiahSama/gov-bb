import type { ErrorMessage, Rule, RuleName } from "./projection/rules";
import { isAuthoredMessage } from "../../model/validation-messages";
import { $installedField } from "../../canvas/field-context";
import { type Setting, type Settings } from "../../canvas/form-nodes";
import { defaultMessage as nativeDefaultMessage } from "../native/native-field-controls";

export {
  autoId,
  KEBAB_ID_PATTERN,
  RESERVED_PAGE_IDS,
  resolveIds,
  slug,
  type Resolved,
} from "../../model/identities";

export type { ErrorMessage, Rule, RuleName } from "./projection/rules";

export function rulesFor(kind: string, settings: Settings, _optionCount: number): Rule[] {
  return legacyFieldAdapter($installedField(kind))?.rules(settings) ?? [];
}

/** The adapter's own wording for a rule, else the native default. */
export function defaultMessage(
  rule: RuleName,
  ctx: { kind: string; label: string; optionCount: number; value?: Setting },
) {
  return (
    legacyFieldAdapter($installedField(ctx.kind))?.message?.(rule, ctx) ??
    nativeDefaultMessage(rule, ctx)
  );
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
