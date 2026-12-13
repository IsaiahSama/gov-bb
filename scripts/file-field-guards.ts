/**
 * Lint the file-upload convention on a parsed recipe: every file element must
 * declare `fileTypes`, as a non-empty array of format strings.
 *
 * There is no implicit default for `fileTypes` — a file field without one
 * cannot say what it accepts, so nothing can establish that an upload is a
 * permitted type. The API's presign gate then refuses any file the browser
 * could not type at all (an extensionless scan), which on a *required* upload
 * leaves a step the applicant cannot pass. That is a recipe defect rather than
 * anything an applicant can act on, so it is caught on the trunk instead of in
 * production.
 *
 * `itemMaxSize` is deliberately NOT required here: an unbounded upload is a
 * judgment call about the service, not a defect that can strand an applicant.
 *
 * For a file component placed directly on a step, only its recipe `overrides`
 * are inspected, because neither file component in the registry ships a
 * `fileTypes` default (`GenericFile` and `UploadDocument` both omit it), so the
 * override is the only place it can come from. If a component ever gains one,
 * this guard would need to merge the component's own validations with its
 * overrides to stay accurate.
 *
 * A block's file fields are checked too (#312): the block is resolved from the
 * registry and each file child merged with the recipe's override for it, keyed
 * by the child's fieldId, as the serving path does.
 *
 * Returns human-readable error strings (empty when clean).
 */
import {
  applyFieldOverrides,
  type FieldOverrides,
} from "@govtech-bb/form-types";
import { BUILTIN_REGISTRY } from "@govtech-bb/registry";

/** Registry refs whose resolved primitive is a file input. */
const FILE_REFS = new Set([
  "components/upload-document",
  "components/generic-file",
]);

interface Elementish {
  ref?: unknown;
  overrides?: {
    fieldId?: unknown;
    validations?: { fileTypes?: { value?: unknown } };
  };
}

function checkTypes(where: string, value: unknown): string | null {
  if (value === undefined)
    return `${where} declares no fileTypes — add a fileTypes validation listing the formats the service accepts`;
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.some((v) => typeof v !== "string" || v.trim() === "")
  )
    return `${where} has an invalid fileTypes.value — expected a non-empty array of format strings`;
  return null;
}

export function checkFileFieldsDeclareTypes(
  recipe: unknown,
  relative: string,
): string[] {
  const errors: string[] = [];
  const steps = (recipe as { steps?: unknown }).steps;
  if (!Array.isArray(steps)) return errors;

  for (const step of steps) {
    const stepId = (step as { stepId?: unknown }).stepId;
    const elements = (step as { elements?: unknown }).elements;
    if (!Array.isArray(elements)) continue;

    elements.forEach((raw, i) => {
      const el = raw as Elementish;
      if (typeof el?.ref !== "string") return;

      const entry = BUILTIN_REGISTRY[el.ref];
      if (entry && "blockId" in entry) {
        for (const child of entry.elements) {
          if (child.htmlType !== "file") continue;
          const override = (
            el.overrides as Record<string, FieldOverrides> | undefined
          )?.[child.fieldId];
          const field = applyFieldOverrides(child, override ?? {});
          const error = checkTypes(
            `${relative}: ${String(stepId)}.${child.fieldId} (${el.ref})`,
            field.validations?.fileTypes?.value,
          );
          if (error) errors.push(error);
        }
        return;
      }
      if (!FILE_REFS.has(el.ref)) return;

      const fieldId =
        typeof el.overrides?.fieldId === "string"
          ? el.overrides.fieldId
          : `element ${i}`;
      const error = checkTypes(
        `${relative}: ${String(stepId)}.${fieldId} (${el.ref})`,
        el.overrides?.validations?.fileTypes?.value,
      );
      if (error) errors.push(error);
    });
  }

  return errors;
}
