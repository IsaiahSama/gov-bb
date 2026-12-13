/**
 * Lint the required-message convention (#2227) on a parsed recipe: every field
 * a citizen must fill in has to fail with a message that names the field, not
 * a field-less one like "This field is required" or "Select an option".
 *
 * The error summary lists each field's message as the link text, so when two
 * required fields on one step both fall through to the generic default the
 * summary shows identical lines and the applicant cannot tell which field is
 * empty (the NHC employment step in the audit showed three). That is a recipe
 * defect, so it is caught on the trunk instead of in production.
 *
 * Any two required fields on one step sharing a message do the same, however
 * well it is worded, so each step is also checked for duplicates (#2723). That
 * is the general case; the denylist is the stricter tier, for a message that
 * is bad even when it appears alone. Show/hide conditions are ignored, so two
 * fields that never show together still need their own messages.
 *
 * Unlike the file-field guard, which does it only for a block's file fields,
 * this one resolves every ref and merges overrides the way the serving path
 * does (`applyFieldOverrides`), because the effective message can come from
 * either side:
 *
 *  - the generic primitives (`components/generic-*`) SHIP the generic message,
 *    so a recipe that only overrides `fieldId` + `label` inherits it;
 *  - `validations` merge per rule key, so an override that restates
 *    `required: { value: true }` over a component with a good message REPLACES
 *    the whole rule and drops the message — the field then falls through to
 *    `defaultValidationMessage("required")` at runtime.
 *
 * Date fields are exempt: `validateDateField` never reaches the required
 * runner and composes its own label-aware `Enter ${label}` when no `error` is
 * authored, so a bare date field already names itself.
 *
 * Returns human-readable error strings (empty when clean).
 */
import type { Block, FieldOverrides, Primitive } from "@govtech-bb/form-types";
import { applyFieldOverrides } from "@govtech-bb/form-types";
import {
  defaultValidationMessage,
  requiredMessageDefect,
  requiredMessageWording,
} from "@govtech-bb/form-validation";

interface Elementish {
  ref?: unknown;
  overrides?: unknown;
}

function isBlock(entry: Primitive | Block): entry is Block {
  return "blockId" in entry;
}

function checkField(field: Primitive, where: string): string | null {
  // The rule lives in @govtech-bb/form-validation so the Form Builder's Deploy
  // gate applies exactly the same one (#2714); only the wording is local.
  const defect = requiredMessageDefect(field);
  if (!defect) return null;

  switch (defect) {
    case "missing": {
      const generic = defaultValidationMessage("required");
      return `${where} has no required.error and would show the generic "${generic}" — add an error naming what to enter`;
    }
    // Not a fallback: `config.error ?? default` takes "" as authored, so the
    // applicant is shown an error with no text rather than the generic one.
    case "blank":
      return `${where} has a blank required.error, so the applicant sees an error with no text — add an error naming what to enter`;
    // Quote what was authored, not the default: the field-less set is five
    // wordings now, so naming the default would point at the wrong string.
    case "generic":
      return `${where} uses the generic "${field.validations?.required?.error}" as its required.error — replace it with an error naming the field`;
  }
}

export function checkRequiredErrorsAreSpecific(
  recipe: unknown,
  relative: string,
  registry: Record<string, Primitive | Block>,
): string[] {
  const errors: string[] = [];
  const steps = (recipe as { steps?: unknown }).steps;
  if (!Array.isArray(steps)) return errors;

  for (const step of steps) {
    const stepId = (step as { stepId?: unknown }).stepId;
    const elements = (step as { elements?: unknown }).elements;
    if (!Array.isArray(elements)) continue;

    // Normalised message → the first authored wording and every field using it.
    const groups = new Map<string, { message: string; fieldIds: string[] }>();

    for (const raw of elements) {
      const el = raw as Elementish;
      if (typeof el?.ref !== "string") continue;
      // Unresolved refs are the ref guard's job; nothing to merge here.
      const entry = registry[el.ref];
      if (!entry) continue;

      const resolved: Primitive[] = isBlock(entry)
        ? entry.elements.map((child) => {
            const childOverride = (
              el.overrides as Record<string, FieldOverrides> | undefined
            )?.[child.fieldId];
            return childOverride
              ? applyFieldOverrides(child, childOverride)
              : child;
          })
        : [
            applyFieldOverrides(
              entry,
              (el.overrides as FieldOverrides | undefined) ?? {},
            ),
          ];

      for (const field of resolved) {
        const where = `${relative}: ${String(stepId)}.${field.fieldId} (${el.ref})`;
        const error = checkField(field, where);
        if (error) {
          errors.push(error);
          continue;
        }
        // A defective message is reported above, so it is not grouped again.
        // An unauthored date is skipped: it shows `Enter ${label}` derived in
        // validate-date.ts, which this check does not reproduce, so two dates
        // with the same label on one step would still collide unseen.
        const required = field.validations?.required;
        if (!required || required.value === false) continue;
        if (typeof required.error !== "string") continue;
        const key = requiredMessageWording(required.error);
        const group = groups.get(key);
        if (group) group.fieldIds.push(field.fieldId);
        else
          groups.set(key, {
            message: required.error,
            fieldIds: [field.fieldId],
          });
      }
    }

    for (const { message, fieldIds } of groups.values()) {
      if (fieldIds.length < 2) continue;
      const names = `${fieldIds.slice(0, -1).join(", ")} and ${fieldIds[fieldIds.length - 1]}`;
      errors.push(
        `${relative}: step ${String(stepId)} — ${names} ${fieldIds.length === 2 ? "both" : "all"} use "${message}" as required.error, so the error summary shows identical links; give each a message naming its field`,
      );
    }
  }

  return errors;
}
