import * as fs from "node:fs";
import * as path from "node:path";
import { placeRefs } from "@govtech-bb/form-runtime";
import { v2 } from "@govtech-bb/form-types";
import { REGISTRY_COMPONENTS_V2 } from "@govtech-bb/registry";

/** The folder RecipeFileLoaderService loads forms from. */
export const RECIPES_DIR = path.resolve(__dirname, "../recipes");

/** A recipe file: its name, the form id it is stored as, and its JSON. */
export type RecipeFile = { file: string; formId: string; raw: unknown };
export type RecipeFolder = { v1: RecipeFile[]; v2: RecipeFile[] };

/**
 * The recipe folder's files, by name, split as the loader tells the formats
 * apart (`v2.formSchemaVersion`, #49): v1 recipes and v2 definitions. The
 * golden specs over the real forms read it (#97).
 */
export function readRecipeFolder(dir = RECIPES_DIR): RecipeFolder {
  const files = fs
    .readdirSync(dir)
    .filter((file) => file.endsWith(".json"))
    .sort()
    .map((file) => ({
      file,
      formId: file.replace(/\.json$/, ""),
      raw: JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")) as unknown,
    }));
  return {
    v1: files.filter(({ raw }) => v2.formSchemaVersion(raw) === 1),
    v2: files.filter(({ raw }) => v2.formSchemaVersion(raw) === 2),
  };
}

// Rich text as one string: a plain string as it is, else its JSON, which
// still holds every word of it.
const text = (value: unknown) =>
  value === undefined || typeof value === "string"
    ? value
    : JSON.stringify(value);

/**
 * A v2 question as the v1 specs read a hydrated field: its ref, if it is
 * one, its id as `fieldId`, and its rules by id as `validations`, each
 * `{ value, error }` (a pattern rule's value is its pattern).
 */
export type FieldView = {
  ref?: string;
  fieldId: string;
  kind: string;
  visible: boolean;
  mask?: string;
  /** An address lookup's targets: the questions it fills. */
  targets?: { coordinates?: string; parish?: string };
  label?: string;
  hint?: string;
  options?: { label?: string }[];
  validations: Record<string, { value?: unknown; error?: string }>;
};

/** A v2 page as the v1 specs read a step, holding only its questions. */
export type PageView = {
  stepId: string;
  role: v2.Page["role"];
  visible: boolean;
  title?: string;
  elements: FieldView[];
};

const configOf = (question: object) =>
  (question as { config?: Pick<FieldView, "mask" | "targets"> }).config;

/** A v2 definition's pages, each ref placed from the v2 registry. */
export function v2Pages(raw: unknown): PageView[] {
  const definition = v2.formDefinitionSchema.parse(raw);
  const placed = placeRefs(definition, REGISTRY_COMPONENTS_V2);
  return definition.steps.map((page, p) => ({
    stepId: page.id,
    role: page.role,
    visible: !("visible" in page) || page.visible !== false,
    title: text(page.title),
    elements: page.elements.flatMap((element, e): FieldView[] => {
      const question = placed.steps[p].elements[e];
      if (question.type !== "question") return [];
      const rules = "validation" in question ? (question.validation ?? []) : [];
      return [
        {
          ...("ref" in element && { ref: element.ref }),
          fieldId: question.id,
          kind: question.kind,
          visible: question.kind === "hidden" || question.visible !== false,
          mask: configOf(question)?.mask,
          targets: configOf(question)?.targets,
          label: text(question.label),
          hint: "hint" in question ? text(question.hint) : undefined,
          options:
            "options" in question
              ? question.options.map(({ label }) => ({ label: text(label) }))
              : undefined,
          validations: Object.fromEntries([
            ...("required" in question && question.required
              ? [
                  [
                    "required",
                    {
                      value: question.required.value,
                      error: question.required.message,
                    },
                  ],
                ]
              : []),
            ...rules.map((rule) => [
              rule.id,
              {
                value:
                  "pattern" in rule
                    ? rule.pattern
                    : "value" in rule
                      ? rule.value
                      : undefined,
                error: rule.message,
              },
            ]),
          ]),
        },
      ];
    }),
  }));
}
