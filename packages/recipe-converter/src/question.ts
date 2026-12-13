import {
  v2,
  type Primitive,
  type ValidationConfig,
} from "@govtech-bb/form-types";
import { markdownBlocks } from "./content";

/*
 * One v1 field, as `applyFieldOverrides` hydrates a `components/generic-*`
 * ref, to an inline v2 question: form-types' v2/questions.ts field table and
 * v2/validation.ts rule table (#31 slice S1, #261), and its rules bounded by
 * another answer or a date's age or lead time (S6, #266), 4-digit years
 * (#287), year rules on a number (#309), and a scaled max and a whole
 * number (#311). What a later feature under #29 converts, or nothing
 * converts, is refused at its path.
 */

/** A path into the v1 recipe. */
export type Path = (string | number)[];

/** A v1 construct this converter doesn't convert, at its path. */
export class UnsupportedConstructError extends Error {
  constructor(
    readonly construct: string,
    readonly path: Path,
  ) {
    super(`Unsupported construct "${construct}" at ${path.join(".")}`);
    this.name = "UnsupportedConstructError";
  }
}

export const refuse = (construct: string, path: Path): never => {
  throw new UnsupportedConstructError(construct, path);
};

/** Refuses the first key of `object` that isn't `known`. */
export function only(
  object: object,
  known: readonly string[],
  path: Path = [],
  prefix = "",
) {
  for (const key of Object.keys(object))
    if (!known.includes(key)) refuse(prefix + key, [...path, key]);
}

/** v1 plain text renders as React text: whitespace runs show as one space. */
export const text = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * A one-option checkbox's option label, markdown in v1 (remark-gfm), as v2's
 * inline rich text when it is one paragraph. One holding a list moves whole
 * to content blocks `id`, `${id}-2`, … just above its question (convert.ts),
 * and the option reads "I agree to the statements above" (#84, owner
 * decision on #262, 11 Dec 2026). Any other markdown is refused.
 */
export function oneTickLabel(label: string, path: Path, id = "label") {
  const blocks = markdownBlocks(label, id, path);
  const [block] = blocks;
  if (blocks.length === 1 && block?.kind === "paragraph")
    return { label: block.content, moved: [] };
  if (!blocks.some(({ kind }) => kind === "list"))
    return refuse("markdown in a one-option checkbox's label", path);
  return { label: "I agree to the statements above", moved: blocks };
}

/**
 * An option's id (A4): its value, or for a value that isn't kebab-case, a
 * kebab-case form of it (convert-84's rule): `non_attendance` gives
 * `non-attendance`, `placeOfEntertainment` `place-of-entertainment`, and
 * `2-bedroom` `bedroom-2`.
 */
export const optionId = (value: string) =>
  v2.idSchema.safeParse(value).success
    ? value
    : value
        .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .replace(/^(\d+)-(.*)$/, "$2-$1");

/** The message v1 shows when a required field is empty. */
export const requiredMessage = (field: Primitive) =>
  text(
    field.validations?.required?.error ??
      (field.htmlType === "date"
        ? `Enter ${asPhrase(text(field.label))}`
        : "This field is required"),
  );

// v1's date wording lowercases a label mid-sentence (validate-date.ts).
const asPhrase = (label: string) =>
  /^[A-Z][a-z]/.test(label)
    ? label.charAt(0).toLowerCase() + label.slice(1)
    : label;

const KINDS: Partial<Record<Primitive["htmlType"], v2.Question["kind"]>> = {
  text: "text",
  textarea: "long-text",
  tel: "phone",
  email: "email",
  number: "number",
  date: "date",
  time: "time",
  file: "file",
  "address-lookup": "address-lookup",
  "opening-hours": "opening-hours",
  "show-hide": "boolean",
};
const PRESENTATIONS: Partial<
  Record<
    Primitive["htmlType"],
    "radio" | "dropdown" | "checkboxes" | "accordion"
  >
> = {
  radio: "radio",
  select: "dropdown",
  checkbox: "checkboxes",
  "checkbox-accordion": "accordion",
};

const FIELD_KEYS = [
  "fieldId",
  "htmlType",
  "label",
  "behaviours",
  "hint",
  "placeholder",
  "defaultValue",
  "isDisabled",
  "isHidden",
  "validations",
  "options",
  "groups",
  "multiple",
  "mask",
  "step",
  "ui",
  "geocodeTargets",
  // Form logic, which convertRecipe writes (#265).
  "conditionalLabel",
  "conditionalHint",
];

// The kinds v1 renders a fieldArray for (repeatable-field.tsx), but number:
// none repeats today.
const REPEATS: Primitive["htmlType"][] = ["text", "textarea", "tel", "email"];

// A 4-digit year, on a number or jobstart's text (#287): a whole number
// from 1000 to 9999, by the owner's decision (a). v1 tests the text typed
// and v2's rules see the number read from it, so "0999" passes v1 and fails
// v2, and "02015" and "2008.0" the reverse (validation.ts note 2).
const YEAR = ["^[0-9]{4}$", "^\\d{4}$"];
export const isYear = (field: Primitive) =>
  ["text", "number"].includes(field.htmlType) &&
  YEAR.includes(field.validations?.pattern?.value as string);

// A literal min of 0 or more, so neither judges a negative number whole.
const wholeFloor = ({ validations }: Primitive) => {
  const { min } = validations ?? {};
  return (
    !!min &&
    Object.keys(min).every((key) => key === "value" || key === "error") &&
    typeof min.value === "number" &&
    min.value >= 0
  );
};

const MB = 1_048_576;
const today = { context: "today" } as const;

type Converted = [v2.ValidationRule["type"], object, v2.RichText] | null;

// A v1 rule with a literal bound (or none) as v2 type, fields and the
// sentence v1 shows with no `error`; null drops it.
function convertRule(
  type: string,
  value: unknown,
  field: Primitive,
  label: string,
  path: Path,
): Converted {
  const { htmlType } = field;
  const on = (...types: Primitive["htmlType"][]) => {
    if (!types.includes(htmlType)) refuse(`${type} on ${htmlType}`, path);
  };
  switch (type) {
    case "minLength":
      // A select's answer is one of its option values: drop the rule only
      // when every value meets it, as v1 then never shows it.
      if (htmlType === "select") {
        if (field.options?.every((o) => o.value.length >= Number(value)))
          return null;
        refuse("minLength on select", path);
      }
      return ["minLength", { value }, `Must be at least ${value} characters`];
    case "maxLength":
      return ["maxLength", { value }, `Must be at most ${value} characters`];
    case "pattern":
      if (htmlType === "radio" && (value === "^yes$" || value === "^no$"))
        return ["equals", { value: value.slice(1, -1) }, "Invalid format"];
      // A two-decimals check on a number sees the number (money-bds).
      if (htmlType === "number" && value === "^-?\\d+(\\.\\d{1,2})?$")
        return ["maxDecimalPlaces", { value: 2 }, "Invalid format"];
      // A year's bounds follow in convertField.
      if (isYear(field)) return ["integer", {}, "Invalid format"];
      // A whole number, beside a min of 0 or more (#267 decision 1,
      // extending #287 (a)): v2 accepts "42.0", and a signed zero such as
      // "-0" as 0 (owner decision on #311), which v1 refuse, and refuses
      // "-5" in min's words alone.
      if (htmlType === "number" && value === "^\\d+$" && wholeFloor(field))
        return ["integer", {}, "Invalid format"];
      // Other number patterns: no rules judge every typing as v1 does (#266).
      if (htmlType === "number")
        refuse(`pattern ${String(value)} on ${htmlType}`, path);
      return ["pattern", { pattern: value, flags: "u" }, "Invalid format"];
    case "email":
      return ["email", {}, "Must be a valid email address"];
    case "phone":
      return ["phone", {}, "Please enter a valid phone number"];
    case "min":
      return ["minimum", { value }, `Must be at least ${value}`];
    case "max":
      return ["maximum", { value }, `Must be at most ${value}`];
    case "gt":
      return [
        "minimum",
        { value, inclusive: false },
        `Must be greater than ${value}`,
      ];
    case "lt":
      return [
        "maximum",
        { value, inclusive: false },
        `Must be less than ${value}`,
      ];
    case "equal":
      on("radio", "select", "checkbox");
      return ["equals", { value }, `Must equal ${value}`];
    case "past":
      return [
        "dateBefore",
        { value: today, inclusive: false },
        `${label} must be in the past`,
      ];
    case "pastOrToday":
      return [
        "dateBefore",
        { value: today },
        `${label} must be today or in the past`,
      ];
    case "futureOrToday":
      return [
        "dateAfter",
        { value: today },
        `${label} must be today or in the future`,
      ];
    // On a number, a year's bounds; convertField adds its integer rule.
    case "minYear":
      if (htmlType === "number")
        return ["minimum", { value }, `Year must be ${value} or later`];
      on("date");
      return [
        "dateAfter",
        { value: `${value}-01-01` },
        `Year must be ${value} or later`,
      ];
    case "maxYear":
      if (htmlType === "number")
        return ["maximum", { value }, `Year must be ${value} or earlier`];
      on("date");
      return [
        "dateBefore",
        { value: `${value}-12-31` },
        `Year must be ${value} or earlier`,
      ];
    case "minItems":
      on("file");
      return ["minFiles", { value }, `Must have at least ${value} item(s)`];
    case "maxItems":
      on("file");
      return ["maxFiles", { value }, `Must have at most ${value} item(s)`];
    case "fileTypes":
      return [
        "fileTypes",
        { value },
        `Allowed file types: ${(value as string[]).join(", ")}`,
      ];
    case "itemMaxSize":
      return [
        "maxFileSize",
        { value: (value as number) / MB, unit: "MB" },
        `Each file must be at most ${value} bytes`,
      ];
    case "maxSize":
      return [
        "maxTotalFileSize",
        { value: (value as number) / MB, unit: "MB" },
        `Total file size must be at most ${value} bytes`,
      ];
    // v1 skips it: a radio's value is not a list.
    case "radio":
      return null;
    default:
      return refuse(type, path);
  }
}

// A min, max, gt or lt on a date's age or lead time (#266): the literal
// rule's, with the age or the date as its subject. v1 counts both in
// America/Barbados, as v2's `today` does in a converted form.
function transformRule(
  type: string,
  config: ValidationConfig,
  field: Primitive,
  label: string,
  path: Path,
): Converted {
  only(config, ["value", "transform", "error"], path, `${type}.`);
  const { value: n, transform } = config;
  const shape = `${type} ${String(n)} with ${transform}`;
  if (
    !["min", "max", "gt", "lt"].includes(type) ||
    field.htmlType !== "date" ||
    !Number.isInteger(n)
  )
    return refuse(`${shape} on ${field.htmlType}`, path);
  const [ruleType, fields, fallback] = convertRule(
    type,
    n,
    field,
    label,
    path,
  )!;
  const strict = (fields as { inclusive?: boolean }).inclusive === false;
  if (transform === "yearsSince") {
    // Whole years: more than n is at least n + 1, less than n at most n - 1.
    const age = strict ? (ruleType === "minimum" ? n + 1 : n - 1) : n;
    if (age < 0) refuse(shape, path);
    return [
      ruleType === "minimum" ? "minAge" : "maxAge",
      { value: age },
      fallback,
    ];
  }
  // 0 days or more from today: today or later.
  if (transform === "daysUntil" && type === "min" && n === 0)
    return ["dateAfter", { value: today }, fallback];
  return refuse(shape, path);
}

// A max scaled by the factor of a choice's answer (validation.ts note 4):
// amount × factor <= v is amount <= v ÷ factor, for a factor above 0. An
// option with no factor fails, as in v1: v2 divides by the fallback 0.
// convertRecipe checks what the reference reads.
function scaledRule(
  type: string,
  config: ValidationConfig,
  field: Primitive,
  path: Path,
  answerOf: AnswerOf,
): Converted {
  only(config, ["value", "scaleBy", "error"], path, `${type}.`);
  const { value, scaleBy } = config;
  const at = [...path, "scaleBy"];
  only(scaleBy!, ["referenceFieldId", "factors"], at, `${type}.scaleBy.`);
  const factors = Object.entries(scaleBy!.factors ?? {});
  if (
    !scaleBy!.factors ||
    type !== "max" ||
    field.htmlType !== "number" ||
    typeof value !== "number" ||
    !factors.every(([, factor]) => Number.isFinite(factor) && factor > 0)
  )
    refuse(`${type} with scaleBy on ${field.htmlType}`, at);
  const lookup = {
    op: "lookup",
    args: [answerOf(scaleBy!)],
    entries: factors.map(([key, factor]) => ({ key, value: factor })),
    fallback: 0,
  };
  return [
    "maximum",
    { value: { op: "divide", args: [value, lookup] } },
    `Must be at most ${value}`,
  ];
}

// v1's date comparisons (rules/date.ts): v2's type, whether the bound itself
// passes, and the words of v1's sentence when the rule has no `error`
// (validate-date.ts).
const COMPARISONS = {
  after: ["dateAfter", false, "after"],
  onOrAfter: ["dateAfter", true, "the same as or after"],
  before: ["dateBefore", false, "before"],
  onOrBefore: ["dateBefore", true, "the same as or before"],
} as const;
// v1's number bounds, and the words of its sentence (rules/number.ts).
const BOUNDS = {
  min: ["minimum", true, "at least"],
  max: ["maximum", true, "at most"],
  gt: ["minimum", false, "greater than"],
  lt: ["maximum", false, "less than"],
} as const;
const REFERENCE = [
  "referenceFieldId",
  "targetStepId",
  "referenceStepId",
  "error",
];

// A rule bounded by another answer (#266). v1 resolves the reference by its
// field id and ignores referenceStepId; convertRecipe checks what it reads.
function referenceRule(
  type: string,
  config: ValidationConfig,
  field: Primitive,
  label: string,
  path: Path,
  answerOf: AnswerOf,
): Converted {
  const answer = answerOf(config);
  if (type in COMPARISONS) {
    only(config, [...REFERENCE, "offsetMonths"], path, `${type}.`);
    if (field.htmlType !== "date") refuse(`${type} on ${field.htmlType}`, path);
    const { offsetMonths: months } = config;
    if (months !== undefined && !Number.isInteger(months))
      refuse(`offsetMonths ${months}`, [...path, "offsetMonths"]);
    const [ruleType, inclusive, words] =
      COMPARISONS[type as keyof typeof COMPARISONS];
    const value =
      months === undefined
        ? answer
        : { op: "addMonths", args: [answer, months] };
    return [
      ruleType,
      { value, ...(!inclusive && { inclusive }) },
      // v1 names the date answered, without the months.
      [
        `${label} must be ${words} `,
        { ...answer, format: { type: "date", style: "long" } },
      ],
    ];
  }
  if (!(type in BOUNDS))
    return refuse(`${type}.referenceFieldId`, [...path, "referenceFieldId"]);
  only(config, REFERENCE, path, `${type}.`);
  if (field.htmlType !== "number") refuse(`${type} on ${field.htmlType}`, path);
  // With no `error`, v1 shows the reference as typed, and v2 the number
  // read from it: "5.50" would show as 5.5. A year's reference is a year
  // (convertRecipe), which shows alike but for the typings YEAR names.
  if (config.error === undefined && !isYear(field))
    refuse(`${type} with a reference and no error`, path);
  // On an optional question, as with a literal bound: a blank answer skips
  // the rule in both, and whitespace runs it only in v1 (B5).
  const [ruleType, inclusive, words] = BOUNDS[type as keyof typeof BOUNDS];
  return [
    ruleType,
    { value: answer, ...(!inclusive && { inclusive }) },
    [`Must be ${words} `, answer],
  ];
}

/**
 * The answer a rule's reference reads (#266): the question its field id names
 * on the page its targetStepId names, with `scope: "form"` from a repeat
 * (#310).
 */
export type AnswerOf = (
  reference: Pick<ValidationConfig, "referenceFieldId" | "targetStepId">,
) => { answer: string; scope?: "form" };

/**
 * The inline question for a hydrated v1 field. `at` is where the field's
 * properties sit in the recipe, for the refusals' paths. The result isn't
 * parsed here: the recipe's conversion checks the whole definition. A
 * one-option checkbox whose label holds a list gets the short label alone:
 * only `convertRecipe` places the statements above it (#294).
 */
export function convertField(
  field: Primitive,
  at: Path = [],
  answerOf: AnswerOf = ({ referenceFieldId }) => ({
    answer: referenceFieldId!,
  }),
): v2.Question {
  only(field, FIELD_KEYS, at);
  // Conditions become form logic, which convertRecipe writes (#264); a
  // fieldArray becomes the question's repeat (#265).
  const { behaviours = [] } = field;
  if (!Array.isArray(behaviours)) refuse("behaviours", [...at, "behaviours"]);
  behaviours.forEach(({ type }, i) => {
    if (!["fieldConditionalOn", "optionalIf", "fieldArray"].includes(type))
      refuse(`behaviour ${type}`, [...at, "behaviours", i]);
  });
  // A field a condition shows (convertRecipe starts it hidden).
  const shown = behaviours.some(({ type }) => type === "fieldConditionalOn");
  const ui = field.ui ?? {};
  only(
    ui,
    ["width", "hideLabel", "hidden", "prefix", "indent"],
    [...at, "ui"],
    "ui.",
  );
  // An indent places a field a condition shows (convertRecipe); else it
  // draws a rail v2 has no place for.
  if (ui.indent && !shown) refuse("ui.indent", [...at, "ui", "indent"]);
  // v1 drops an isHidden or ui.hidden field's answer whatever its conditions.
  if (behaviours.length && (field.isHidden || ui.hidden))
    refuse("behaviours on a hidden field", [...at, "behaviours"]);
  // A text year is a number question (#287), with only the rules v1 runs
  // on a number's text alike: a text rule would see v2's number.
  if (field.htmlType === "text" && isYear(field)) {
    only(
      field.validations!,
      ["required", "pattern", ...Object.keys(BOUNDS)],
      [...at, "validations"],
      "on a text year: ",
    );
    field = { ...field, htmlType: "number" };
  }
  const { fieldId: id, htmlType } = field;
  const label = text(field.label);
  if (ui.hidden) {
    // v1 still runs a hidden field's rules and sends its default. No slice
    // names them yet, so they stay refused until #267, which takes the rest.
    only(
      field,
      ["fieldId", "htmlType", "label", "validations", "ui", "behaviours"],
      at,
    );
    const { required, ...rules } = field.validations ?? {};
    only(rules, [], [...at, "validations"]);
    if (required && required.value !== false)
      refuse("required on a hidden field", [...at, "validations", "required"]);
    return { type: "question", id, kind: "hidden", label };
  }

  const q: Record<string, unknown> = { type: "question", id, label };
  const config: Record<string, unknown> = {};
  const presentation = PRESENTATIONS[htmlType];
  if (KINDS[htmlType]) q.kind = KINDS[htmlType];
  else if (presentation) {
    q.kind = "choice";
    const oneTick = htmlType === "checkbox" && field.options?.length === 1;
    const option = (o: { label: string; value: string }, path: Path) => {
      only(o, ["label", "value", "disabled"], path);
      const label = oneTick
        ? oneTickLabel(o.label, [...path, "label"]).label
        : text(o.label);
      return { id: optionId(o.value), label, value: o.value };
    };
    let options: v2.Option[];
    if (presentation === "accordion") {
      const groups = field.groups ?? [];
      options = groups.flatMap((g, i) => {
        only(g, ["label", "higherRisk", "options"], [...at, "groups", i]);
        return g.options.map((o, j) =>
          option(o, [...at, "groups", i, "options", j]),
        );
      });
      config.groups = groups.map((g, i) => ({
        id: `group-${i + 1}`,
        label: text(g.label),
        ...(g.higherRisk !== undefined && { higherRisk: g.higherRisk }),
        optionIds: g.options.map((o) => optionId(o.value)),
      }));
    } else {
      options = (field.options ?? []).map((o, i) =>
        option(o, [...at, "options", i]),
      );
    }
    if (htmlType === "checkbox" && options.length === 0) {
      // Owner decision on #31 and #84: jobstart's checkbox with no options
      // becomes a one-option checkbox, its label hidden so the text shows once.
      if (id !== "previous-working-here")
        refuse("checkbox with no options", [...at, "options"]);
      options = [
        {
          id: "currently-working-here",
          label,
          value: "currently-working-here",
        },
      ];
      q.parts = { label: { visible: false } };
    }
    q.options = options;
    config.selection =
      presentation === "accordion" ||
      (presentation === "checkboxes" && options.length > 1)
        ? "multiple"
        : "single";
    config.presentation = presentation;
  } else refuse(`htmlType ${htmlType}`, [...at, "htmlType"]);
  if (field.groups && presentation !== "accordion")
    refuse(`groups on ${htmlType}`, [...at, "groups"]);
  if (field.multiple && htmlType !== "file")
    refuse(`multiple on ${htmlType}`, [...at, "multiple"]);

  behaviours.forEach((b, i) => {
    if (b.type !== "fieldArray") return;
    const path = [...at, "behaviours", i];
    const { min, max, addAnotherLabel } = b;
    only(b, ["type", "min", "max", "addAnotherLabel"], path);
    if (q.repeat) refuse("a second fieldArray", path);
    if (!REPEATS.includes(htmlType)) refuse(`fieldArray on ${htmlType}`, path);
    // v1 starts its inputs with the default; v2 has no default per input.
    if (field.defaultValue !== undefined)
      refuse("fieldArray with a default", path);
    // v1 floors min at 1 and max at min; no recipe needs either.
    if (
      !Number.isInteger(min) ||
      min < 1 ||
      !Number.isInteger(max) ||
      max < min
    )
      refuse(`fieldArray min ${min} max ${max}`, path);
    q.repeat = {
      min,
      max,
      ...(addAnotherLabel && { addLabel: addAnotherLabel }),
    };
  });
  if (field.hint) q.hint = text(field.hint);
  if (field.isHidden) q.visible = false;
  if (field.isDisabled) q.disabled = true;
  if (field.defaultValue !== undefined) q.default = field.defaultValue;
  if (ui.hideLabel) q.parts = { label: { visible: false } };
  // Radios, dates and files don't draw a width today.
  if (ui.width && !["radio", "date", "file"].includes(htmlType))
    config.width = ui.width;
  // A select doesn't show its placeholder today.
  if (field.placeholder && htmlType !== "select")
    config.placeholder = field.placeholder;
  if (field.mask) config.mask = field.mask;
  if (field.step !== undefined)
    config[htmlType === "time" ? "stepSeconds" : "step"] = field.step;
  if (field.multiple) config.multiple = true;
  if (ui.prefix) config.prefix = ui.prefix;
  if (field.geocodeTargets) {
    const { line2FieldId, parishFieldId, coordinatesFieldId, ...rest } =
      field.geocodeTargets;
    only(rest, [], [...at, "geocodeTargets"], "geocodeTargets.");
    config.targets = {
      ...(line2FieldId && { line2: line2FieldId }),
      ...(parishFieldId && { parish: parishFieldId }),
      ...(coordinatesFieldId && { coordinates: coordinatesFieldId }),
    };
  }
  // A show-hide has no review row, as in v1 (questions.ts).
  if (htmlType === "show-hide") {
    config.presentation = "disclosure";
    q.review = false;
  }
  if (Object.keys(config).length) q.config = config;

  const { required, ...rules } = field.validations ?? {};
  if (required) {
    only(required, ["value", "error"], [...at, "validations", "required"]);
    if (required.value !== false)
      q.required = {
        value: true,
        message: requiredMessage(field),
      };
  }
  // A year on a number (validation.ts): v1's minYear and maxYear fail a
  // year that isn't whole, so v2 adds an integer rule with the minYear
  // rule's message, or the year pattern's.
  if (
    htmlType === "number" &&
    rules.maxYear &&
    !rules.minYear &&
    !isYear(field)
  )
    refuse("maxYear on a number with no minYear", [
      ...at,
      "validations",
      "maxYear",
    ]);
  const validation = Object.entries(rules).flatMap(([type, config]) => {
    const path = [...at, "validations", type];
    if (!config) return [];
    let converted: Converted;
    if (config.referenceFieldId !== undefined)
      converted = referenceRule(type, config, field, label, path, answerOf);
    else if (config.transform !== undefined)
      converted = transformRule(type, config, field, label, path);
    else if (config.scaleBy !== undefined)
      converted = scaledRule(type, config, field, path, answerOf);
    else if (config.currentYear !== undefined) {
      // v1 reads the year when it validates (rules/date.ts), as v2's today.
      only(config, ["currentYear", "error"], path, `${type}.`);
      if (type !== "maxYear" || htmlType !== "number")
        refuse(`${type}.currentYear on ${htmlType}`, [...path, "currentYear"]);
      if (!config.currentYear)
        refuse("maxYear.currentYear false", [...path, "currentYear"]);
      // v1's sentence names the year; a message can't hold an expression.
      if (config.error === undefined)
        refuse("maxYear.currentYear with no error", path);
      converted = ["maximum", { value: { op: "year", args: [today] } }, ""];
    } else {
      only(config, ["value", "error"], path, `${type}.`);
      converted = convertRule(type, config.value, field, label, path);
    }
    if (!converted) return [];
    const [ruleType, fields, fallback] = converted;
    const message =
      config.error !== undefined || typeof fallback === "string"
        ? text(config.error ?? (fallback as string))
        : fallback;
    const rule = { id: type, type: ruleType, message, ...fields };
    // A year (YEAR): a whole number, and its bounds, each with its message.
    if (type === "pattern" && isYear(field))
      return [
        rule,
        { id: "pattern-min", type: "minimum", message, value: 1000 },
        { id: "pattern-max", type: "maximum", message, value: 9999 },
      ];
    if (type === "minYear" && htmlType === "number" && !isYear(field))
      return [rule, { id: "integer", type: "integer", message }];
    return [rule];
  });
  if (validation.length) q.validation = validation;
  return q as v2.Question;
}
