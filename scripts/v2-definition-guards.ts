import { v2, type Primitive } from "@govtech-bb/form-types";
import {
  requiredMessageDefect,
  requiredMessageWording,
} from "@govtech-bb/form-validation";
import { REGISTRY_COMPONENTS_V2 } from "@govtech-bb/registry";

/**
 * The checks validate-recipes runs on a v2 definition file (#93), as the API
 * runs them before it loads one (`parseV2Definition`): the v2 schema, whose
 * refinements reject an id used twice in the form (ADR 0020), an `id` equal
 * to the file name, and the definition validator against the v2 registry
 * (#90). All but `checkServable`: what the API serves changes as the v2 work
 * lands, and a stored definition may get ahead of it. Pure, so editor_v2's
 * save can run the same checks (ADR 0142). The v2 field guards (#94) join
 * the returned list.
 *
 * v1's field guards (#94): validateDefinition already holds three of them,
 * `file-types-missing` (`checkFileFieldsDeclareTypes`), the strict overrides
 * schema (`checkOverrideKeys`) and `unknown-component`
 * (`checkRegistryRefsResolve`). Each issue names the page and element its
 * path points into. `checkRequiredMessages` is the fourth.
 *
 * v1's processor guards (#95) need nothing here. `checkWebhookRecipe`'s
 * rules are the CAMS connector's: its strict schema refuses a blank
 * `programmeCode` and any `url`, `endpoint` or `auth`, and
 * validateDefinition reports an applicant question or excluded page that
 * doesn't exist (`unknown-reference`, naming the id). Catchment routing is
 * the connector's own, so `checkCatchmentRoutingHasMapping` can't fail, and
 * validateDefinition reports a routing question that doesn't exist.
 *
 * Canonical serialization is the script's, shared with v1: `serializeRecipe`
 * picks the v2 schema's key order.
 *
 * Returns human-readable error strings (empty when clean).
 */
export function checkV2Definition(
  parsed: unknown,
  fileFormId: string,
  where: string,
): string[] {
  const result = v2.formDefinitionSchema.safeParse(parsed);
  if (!result.success) {
    return [`${where}: schema validation failed — ${result.error.message}`];
  }
  const { id } = result.data;
  if (id !== fileFormId) {
    return [
      `${where}: filename "${fileFormId}" does not match definition.id "${id}"`,
    ];
  }
  return [
    ...v2
      .validateDefinition(parsed, REGISTRY_COMPONENTS_V2)
      .map(
        ({ code, path, message }) =>
          `${where}: ${code} at ${path.join(".")}${named(result.data, path)}: ${message}`,
      ),
    ...checkRequiredMessages(result.data, where),
  ];
}

// The page and element a path points into, by id: " (about.upload)".
function named({ steps }: v2.FormDefinition, path: PropertyKey[]): string {
  const [s, i, e, j] = path;
  const page = s === "steps" && typeof i === "number" ? steps[i] : undefined;
  if (!page) return "";
  const element =
    e === "elements" && typeof j === "number" ? page.elements[j] : undefined;
  return ` (${page.id}${element ? `.${v2.effectiveId(element)}` : ""})`;
}

// A message's text. A reference stands in as its JSON: it names an answer,
// so the message is neither blank nor field-less.
const plain = (message: v2.RichText): string =>
  typeof message === "string"
    ? message
    : message
        .map((part) =>
          typeof part === "string"
            ? part
            : "text" in part
              ? part.text
              : JSON.stringify(part),
        )
        .join("");

/**
 * v1's `checkRequiredErrorsAreSpecific` (#2227, #2723) on a v2 definition:
 * every required question's message names it, and no two required questions
 * on one page share one. A ref's question is its component with its
 * overrides merged, so an inherited message counts. The schema refuses a
 * `required` with no message, inline or merged (validateDefinition's
 * `invalid-override`), so v1's `missing` can't happen here. As in v1, only
 * `value: true` counts and show/hide rules are ignored.
 */
function checkRequiredMessages(
  form: v2.FormDefinition,
  where: string,
): string[] {
  const errors: string[] = [];
  for (const page of form.steps) {
    // Normalised wording → the first message and every question using it.
    const groups = new Map<string, { message: string; ids: string[] }>();
    for (const element of page.elements) {
      let question: v2.Question | undefined;
      if ("ref" in element) {
        // validateDefinition reports a ref that doesn't resolve or merge.
        const component = (REGISTRY_COMPONENTS_V2 as v2.Registry)[element.ref];
        const merged =
          component &&
          v2.questionSchema.safeParse(v2.mergeOverrides(component, element));
        question = merged?.success ? merged.data : undefined;
      } else if (element.type === "question") question = element;
      const required =
        question && "required" in question ? question.required : undefined;
      if (!question || required?.value !== true) continue;

      const message = plain(required.message);
      const at = `${where}: ${page.id}.${question.id}${"ref" in element ? ` (${element.ref})` : ""}`;
      // v1's rule, so the two can't drift; only the wording is local.
      const defect = requiredMessageDefect({
        validations: { required: { value: true, error: message } },
      } as Primitive);
      if (defect === "blank")
        errors.push(
          `${at} has a blank required.message, so the applicant sees an error with no text — add a message naming what to enter`,
        );
      else if (defect)
        errors.push(
          `${at} uses the generic "${message}" as its required.message — replace it with a message naming the question`,
        );
      else {
        const key = requiredMessageWording(message);
        const group = groups.get(key);
        if (group) group.ids.push(question.id);
        else groups.set(key, { message, ids: [question.id] });
      }
    }
    for (const { message, ids } of groups.values()) {
      if (ids.length < 2) continue;
      const names = `${ids.slice(0, -1).join(", ")} and ${ids[ids.length - 1]}`;
      errors.push(
        `${where}: page ${page.id} — ${names} ${ids.length === 2 ? "both" : "all"} use "${message}" as required.message, so the error summary shows identical links; give each a message naming its question`,
      );
    }
  }
  return errors;
}
