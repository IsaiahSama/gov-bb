import type { RecipeVisibility } from "./service-contract.type";

/**
 * The "a form in the list" contract, single-sourced here so producer and
 * consumer can't drift (issue #1403 / ARCH-01).
 */

/**
 * One entry in apps/api's `/form-definitions` index. Produced by
 * FormDefinitionsService and consumed by apps/forms (the list page) and by
 * Feature flagging's catalogue (with the user's GitHub token, so non-public
 * forms are included — #2902).
 */
export interface PublicFormSummary {
  formId: string;
  title: string;
  version: string;
  /**
   * Grouping category for the landing page — sourced from the form's
   * contactDetails.title (e.g. the owning ministry/department). Omitted by
   * the API when the recipe has no contactDetails; the landing page buckets
   * those under "Unknown".
   */
  category?: string;
  /**
   * The form's launch-gate visibility (#1835). Present only on the authoring
   * list (a valid preview token was supplied); omitted on the public index, so
   * the default no-token response is unchanged. Absent is treated as `public`.
   */
  visibility?: RecipeVisibility;
  /**
   * The form's application deadline (#1936), ISO-8601 with offset. Present when
   * the recipe sets `meta.closingDateTime`; used by the API's `/closed`
   * endpoint to decide which public forms have passed their deadline.
   */
  closingDateTime?: string;
}
