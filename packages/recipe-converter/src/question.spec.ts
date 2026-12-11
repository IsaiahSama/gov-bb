import type { Primitive, v2 } from "@govtech-bb/form-types";
// Relative: the parity table is test-only, outside form-runtime's index.
import { v1ToV2 } from "../../form-runtime/src/parity/v1-to-v2";
import { convertField, UnsupportedConstructError } from "./question";

const field = (htmlType: string, rest: object = {}) =>
  ({ fieldId: "q", label: "Q", htmlType, ...rest }) as Primitive;
const question = (kind: string, rest: object = {}) =>
  ({ type: "question", id: "q", label: "Q", kind, ...rest }) as v2.Question;
const opts = (...values: string[]) =>
  values.map((value) => ({ label: value, value }));
const SHOW = { targetFieldId: "a", operator: "equal", value: "x" } as const;
const choice = (selection: string, presentation: string, rest: object = {}) =>
  question("choice", {
    options: [
      { id: "a", label: "a", value: "a" },
      { id: "b", label: "b", value: "b" },
    ],
    config: { selection, presentation },
    ...rest,
  });

// One case per row of form-types' v2/questions.ts field table that a
// `components/generic-*` ref can reach in slice S1 (#261).
describe("convertField: the questions.ts field table", () => {
  it.each<[string, Primitive, v2.Question]>([
    ["htmlType text → text", field("text"), question("text")],
    ["textarea → long-text", field("textarea"), question("long-text")],
    ["tel → phone", field("tel"), question("phone")],
    ["email → email", field("email"), question("email")],
    ["number → number", field("number"), question("number")],
    ["date → date", field("date"), question("date")],
    ["time → time", field("time"), question("time")],
    ["file → file", field("file"), question("file")],
    [
      "radio → choice, single, radio",
      field("radio", { options: opts("a", "b") }),
      choice("single", "radio"),
    ],
    [
      "select → choice, single, dropdown; multiple: false dropped",
      field("select", { options: opts("a", "b"), multiple: false }),
      choice("single", "dropdown"),
    ],
    [
      "checkbox with several options → choice, multiple, checkboxes",
      field("checkbox", { options: opts("a", "b") }),
      choice("multiple", "checkboxes"),
    ],
    [
      "checkbox with one option → choice, single, checkboxes",
      field("checkbox", { options: [{ label: "I agree", value: "agree" }] }),
      question("choice", {
        options: [{ id: "agree", label: "I agree", value: "agree" }],
        config: { selection: "single", presentation: "checkboxes" },
      }),
    ],
    [
      "checkbox with no options (jobstart's previous-working-here) → a one-option checkbox, its label hidden",
      {
        fieldId: "previous-working-here",
        label: "I am currently working here ",
        htmlType: "checkbox",
        options: [],
        validations: { required: { value: false } },
      },
      {
        type: "question",
        id: "previous-working-here",
        kind: "choice",
        label: "I am currently working here",
        parts: { label: { visible: false } },
        options: [
          {
            id: "currently-working-here",
            label: "I am currently working here",
            value: "currently-working-here",
          },
        ],
        config: { selection: "single", presentation: "checkboxes" },
      },
    ],
    [
      "checkbox-accordion → choice, multiple, accordion: groups' options in order, groups list their ids; label and higherRisk kept",
      field("checkbox-accordion", {
        groups: [
          { label: "Meat", higherRisk: true, options: opts("a") },
          { label: "Fruit", options: opts("b") },
        ],
      }),
      choice("multiple", "accordion", {
        config: {
          selection: "multiple",
          presentation: "accordion",
          groups: [
            {
              id: "group-1",
              label: "Meat",
              higherRisk: true,
              optionIds: ["a"],
            },
            { id: "group-2", label: "Fruit", optionIds: ["b"] },
          ],
        },
      }),
    ],
    [
      "checkbox-accordion: a group lists a non-kebab value by its option id (A4)",
      field("checkbox-accordion", {
        groups: [{ label: "Rooms", options: opts("2-bedroom") }],
      }),
      question("choice", {
        options: [{ id: "bedroom-2", label: "2-bedroom", value: "2-bedroom" }],
        config: {
          selection: "multiple",
          presentation: "accordion",
          groups: [{ id: "group-1", label: "Rooms", optionIds: ["bedroom-2"] }],
        },
      }),
    ],
    [
      "empty behaviours → none",
      field("text", { behaviours: [] }),
      question("text"),
    ],
    [
      "fieldConditionalOn → no change: convertRecipe starts it hidden, and writes the rule and the indent's layout (#264)",
      field("text", {
        ui: { indent: true },
        behaviours: [{ type: "fieldConditionalOn", ...SHOW }],
      }),
      question("text"),
    ],
    [
      "optionalIf alone → no change; convertRecipe writes the rule (#264)",
      field("text", { behaviours: [{ type: "optionalIf", ...SHOW }] }),
      question("text"),
    ],
    [
      "ui.hidden → hidden",
      field("text", { ui: { hidden: true }, validations: {} }),
      { type: "question", id: "q", kind: "hidden", label: "Q" },
    ],
    [
      "ui.hidden with required: false → hidden",
      field("text", {
        ui: { hidden: true },
        validations: { required: { value: false } },
      }),
      { type: "question", id: "q", kind: "hidden", label: "Q" },
    ],
    [
      "minLength on a select whose every value meets it → dropped",
      field("select", {
        options: opts("ab", "abc"),
        validations: { minLength: { value: 2 } },
      }),
      question("choice", {
        options: [
          { id: "ab", label: "ab", value: "ab" },
          { id: "abc", label: "abc", value: "abc" },
        ],
        config: { selection: "single", presentation: "dropdown" },
      }),
    ],
    [
      "label, hint: plain text, whitespace runs as one space",
      field("text", { label: " Your\n  name ", hint: "As on\tyour ID" }),
      question("text", { label: "Your name", hint: "As on your ID" }),
    ],
    [
      "placeholder on text → config.placeholder",
      field("text", { placeholder: "e.g. 1" }),
      question("text", { config: { placeholder: "e.g. 1" } }),
    ],
    [
      "placeholder on select → dropped",
      field("select", { options: opts("a", "b"), placeholder: "Pick" }),
      choice("single", "dropdown"),
    ],
    [
      "mask → config.mask",
      field("text", { mask: "999-9999" }),
      question("text", { config: { mask: "999-9999" } }),
    ],
    [
      "step on number → config.step",
      field("number", { step: 0.5 }),
      question("number", { config: { step: 0.5 } }),
    ],
    [
      "step on time → config.stepSeconds",
      field("time", { step: 1800 }),
      question("time", { config: { stepSeconds: 1800 } }),
    ],
    [
      "multiple on file → config.multiple",
      field("file", { multiple: true }),
      question("file", { config: { multiple: true } }),
    ],
    [
      "multiple: false on file → dropped",
      field("file", { multiple: false }),
      question("file"),
    ],
    [
      "defaultValue → default",
      field("number", { defaultValue: 1 }),
      question("number", { default: 1 }),
    ],
    [
      "isDisabled → disabled",
      field("text", { isDisabled: true }),
      question("text", { disabled: true }),
    ],
    [
      "isHidden: true → visible: false",
      field("text", { isHidden: true }),
      question("text", { visible: false }),
    ],
    [
      "isHidden: false → dropped",
      field("text", { isHidden: false }),
      question("text"),
    ],
    [
      "options: a value that isn't kebab-case gets a kebab-case id and keeps its value (A4)",
      field("radio", {
        options: [
          { label: "2 bedroom", value: "2-bedroom" },
          { label: "Absent", value: "non_attendance" },
          { label: "Venue", value: "placeOfEntertainment" },
        ],
      }),
      question("choice", {
        options: [
          { id: "bedroom-2", label: "2 bedroom", value: "2-bedroom" },
          { id: "non-attendance", label: "Absent", value: "non_attendance" },
          {
            id: "place-of-entertainment",
            label: "Venue",
            value: "placeOfEntertainment",
          },
        ],
        config: { selection: "single", presentation: "radio" },
      }),
    ],
    [
      "options on text → dropped",
      field("text", { options: opts("a") }),
      question("text"),
    ],
    [
      "option disabled → dropped",
      field("radio", {
        options: [{ label: "a", value: "a", disabled: true }, ...opts("b")],
      }),
      choice("single", "radio"),
    ],
    [
      "ui.width → config.width",
      field("text", { ui: { width: "short" } }),
      question("text", { config: { width: "short" } }),
    ],
    [
      "ui.width on radio, date, file → dropped",
      field("date", { ui: { width: "short" } }),
      question("date"),
    ],
    [
      "ui.hideLabel: true → parts.label.visible: false",
      field("text", { ui: { hideLabel: true } }),
      question("text", { parts: { label: { visible: false } } }),
    ],
    [
      "ui.hideLabel: false → dropped",
      field("text", { ui: { hideLabel: false } }),
      question("text"),
    ],
    [
      "required: false → no required",
      field("text", { validations: { required: { value: false } } }),
      question("text"),
    ],
    [
      'required with no error → "This field is required"',
      field("text", { validations: { required: { value: true } } }),
      question("text", {
        required: { value: true, message: "This field is required" },
      }),
    ],
    [
      "rules with no error → the sentence v1 shows",
      field("file", {
        validations: {
          fileTypes: { value: [".pdf", ".png"] },
          itemMaxSize: { value: 5_242_880 },
          minItems: { value: 1 },
        },
      }),
      question("file", {
        validation: [
          {
            id: "fileTypes",
            type: "fileTypes",
            message: "Allowed file types: .pdf, .png",
            value: [".pdf", ".png"],
          },
          {
            id: "itemMaxSize",
            type: "maxFileSize",
            message: "Each file must be at most 5242880 bytes",
            value: 5,
            unit: "MB",
          },
          {
            id: "minItems",
            type: "minFiles",
            message: "Must have at least 1 item(s)",
            value: 1,
          },
        ],
      }),
    ],
    // The named components' rows (#262).
    [
      "show-hide → boolean, disclosure, no review row",
      field("show-hide", { hint: "More" }),
      question("boolean", {
        hint: "More",
        config: { presentation: "disclosure" },
        review: false,
      }),
    ],
    [
      "address-lookup, geocodeTargets → address-lookup, config.targets",
      field("address-lookup", {
        ui: { width: "long" },
        geocodeTargets: {
          line2FieldId: "line-2",
          parishFieldId: "parish",
          coordinatesFieldId: "coordinates",
        },
      }),
      question("address-lookup", {
        config: {
          width: "long",
          targets: {
            line2: "line-2",
            parish: "parish",
            coordinates: "coordinates",
          },
        },
      }),
    ],
    [
      "opening-hours → opening-hours",
      field("opening-hours"),
      question("opening-hours"),
    ],
    [
      "ui.prefix → config.prefix",
      field("number", { ui: { prefix: "BDS $" } }),
      question("number", { config: { prefix: "BDS $" } }),
    ],
    [
      "behaviours fieldArray → repeat: min, max, and addAnotherLabel as addLabel",
      field("tel", {
        behaviours: [
          { type: "fieldArray", min: 1, max: 4, addAnotherLabel: "Add one" },
        ],
      }),
      question("phone", { repeat: { min: 1, max: 4, addLabel: "Add one" } }),
    ],
    [
      "fieldArray with no addAnotherLabel → no addLabel (today's default)",
      field("textarea", {
        behaviours: [{ type: "fieldArray", min: 2, max: 2 }],
      }),
      question("long-text", { repeat: { min: 2, max: 2 } }),
    ],
    [
      "conditionalLabel, conditionalHint → form logic (convertRecipe)",
      field("email", { conditionalLabel: [], conditionalHint: [] }),
      question("email"),
    ],
  ])("%s", (_, v1, expected) => {
    expect(convertField(v1)).toEqual(expected);
  });

  // Rows a later slice converts (#263-#267), or content.ts converts, refused
  // at the construct.
  it.each<[string, Primitive, string, (string | number)[]]>([
    [
      "content (content.ts)",
      field("content"),
      "htmlType content",
      ["htmlType"],
    ],
    [
      "content, variant, summary (content.ts)",
      field("text", { content: "x" }),
      "content",
      ["content"],
    ],
    [
      "bullets in a one-option checkbox's label (#262)",
      field("checkbox", { options: [{ label: "- a\n- b", value: "a" }] }),
      "markdown in a one-option checkbox's label",
      ["options", 0, "label"],
    ],
    [
      "a geocode target nothing converts",
      field("address-lookup", { geocodeTargets: { townFieldId: "t" } }),
      "geocodeTargets.townFieldId",
      ["geocodeTargets", "townFieldId"],
    ],
    [
      "a step's behaviour on a field",
      field("text", {
        behaviours: [
          { type: "optionalIf", ...SHOW },
          { type: "repeatable", min: 1, max: 2 },
        ],
      }),
      "behaviour repeatable",
      ["behaviours", 1],
    ],
    [
      "a fieldArray on a kind v1 doesn't repeat",
      field("radio", {
        options: opts("a", "b"),
        behaviours: [{ type: "fieldArray", min: 1, max: 2 }],
      }),
      "fieldArray on radio",
      ["behaviours", 0],
    ],
    [
      "a fieldArray on a number (none today)",
      field("number", { behaviours: [{ type: "fieldArray", min: 1, max: 2 }] }),
      "fieldArray on number",
      ["behaviours", 0],
    ],
    [
      "a fieldArray with a default, which v1 puts in its first input",
      field("text", {
        defaultValue: "x",
        behaviours: [{ type: "fieldArray", min: 1, max: 2 }],
      }),
      "fieldArray with a default",
      ["behaviours", 0],
    ],
    [
      "a fieldArray min below 1, which v1 reads as 1",
      field("text", { behaviours: [{ type: "fieldArray", min: 0, max: 2 }] }),
      "fieldArray min 0 max 2",
      ["behaviours", 0],
    ],
    [
      "a fieldArray max below its min, which v1 reads as the min",
      field("text", { behaviours: [{ type: "fieldArray", min: 2, max: 1 }] }),
      "fieldArray min 2 max 1",
      ["behaviours", 0],
    ],
    [
      "a fieldArray with no max, where v1 can't add an input",
      field("text", { behaviours: [{ type: "fieldArray", min: 1 }] }),
      "fieldArray min 1 max undefined",
      ["behaviours", 0],
    ],
    [
      "a second fieldArray",
      field("text", {
        behaviours: [
          { type: "fieldArray", min: 1, max: 2 },
          { type: "fieldArray", min: 1, max: 3 },
        ],
      }),
      "a second fieldArray",
      ["behaviours", 1],
    ],
    [
      "a fieldArray key nothing converts",
      field("text", {
        behaviours: [{ type: "fieldArray", min: 1, max: 2, foo: 1 }],
      }),
      "foo",
      ["behaviours", 0, "foo"],
    ],
    [
      "a condition on an isHidden field, which v1 always hides",
      field("text", {
        isHidden: true,
        behaviours: [{ type: "fieldConditionalOn", ...SHOW }],
      }),
      "behaviours on a hidden field",
      ["behaviours"],
    ],
    [
      "a condition on a ui.hidden field",
      field("text", {
        ui: { hidden: true },
        behaviours: [{ type: "optionalIf", ...SHOW }],
      }),
      "behaviours on a hidden field",
      ["behaviours"],
    ],
    [
      "behaviours that aren't a list",
      field("text", { behaviours: {} }),
      "behaviours",
      ["behaviours"],
    ],
    [
      "ui.indent on a field no condition shows",
      field("text", {
        ui: { indent: true },
        behaviours: [{ type: "optionalIf", ...SHOW }],
      }),
      "ui.indent",
      ["ui", "indent"],
    ],
    [
      "a conditionalLabel on a hidden field, which shows no label",
      field("text", { ui: { hidden: true }, conditionalLabel: [] }),
      "conditionalLabel",
      ["conditionalLabel"],
    ],
    [
      "a checkbox with no options other than jobstart's",
      field("checkbox", { options: [] }),
      "checkbox with no options",
      ["options"],
    ],
    [
      "a required hidden field (v1 runs its rules)",
      field("text", {
        ui: { hidden: true },
        validations: { required: { value: true } },
      }),
      "required on a hidden field",
      ["validations", "required"],
    ],
    [
      "a rule on a hidden field",
      field("text", {
        ui: { hidden: true },
        validations: { maxLength: { value: 5 } },
      }),
      "maxLength",
      ["validations", "maxLength"],
    ],
    [
      "a hint on a hidden field",
      field("text", { ui: { hidden: true }, hint: "h" }),
      "hint",
      ["hint"],
    ],
    [
      "a default on a hidden field",
      field("text", { ui: { hidden: true }, defaultValue: "x" }),
      "defaultValue",
      ["defaultValue"],
    ],
    [
      "minLength on a select with a shorter value",
      field("select", {
        options: opts("a", "abc"),
        validations: { minLength: { value: 2 } },
      }),
      "minLength on select",
      ["validations", "minLength"],
    ],
    [
      "jobstart's text years (#266)",
      field("text", { validations: { pattern: { value: "^[0-9]{4}$" } } }),
      "pattern ^[0-9]{4}$ on text",
      ["validations", "pattern"],
    ],
    [
      "groups on a radio",
      field("radio", { options: opts("a", "b"), groups: [] }),
      "groups on radio",
      ["groups"],
    ],
    [
      "multiple: true on a select",
      field("select", { options: opts("a", "b"), multiple: true }),
      "multiple on select",
      ["multiple"],
    ],
    [
      "equal on text",
      field("text", { validations: { equal: { value: "x" } } }),
      "equal on text",
      ["validations", "equal"],
    ],
    [
      "minYear on a number (#267)",
      field("number", { validations: { minYear: { value: 1900 } } }),
      "minYear on number",
      ["validations", "minYear"],
    ],
    [
      "maxYear on a number (#267)",
      field("number", { validations: { maxYear: { value: 2000 } } }),
      "maxYear on number",
      ["validations", "maxYear"],
    ],
    [
      "a rule nothing converts",
      field("text", { validations: { contains: { value: "x" } } }),
      "contains",
      ["validations", "contains"],
    ],
  ])("refuses %s", (_, v1, construct, path) => {
    expect(() => convertField(v1, ["at"])).toThrow(
      expect.objectContaining({
        name: "UnsupportedConstructError",
        construct,
        path: ["at", ...path],
      }),
    );
  });
});

// The rule rows of form-runtime's parity table (#116). S1 converts the
// literal-bound ones, and S2 money-bds's two-decimals pattern (#262); the
// rest read another answer, a transform or a number pattern, which #266 and
// #267 convert, so they are refused.
const LATER = new Set([
  'pattern "^\\d+$" on a number → integer (nhc-rental-application\'s occupant-age)',
  'pattern "^\\d{4}$" on a number → integer, minimum 1000 and maximum 9999, each with its message (temp-teacher-application-barbados)',
  'text years with pattern "^[0-9]{4}$", and gt f with no error → number questions: the pattern as above, and minimum f, inclusive false, with the sentence v1 shows (jobstart-plus-programme)',
  "referenceFieldId on min, max → the bound is f",
  "max v with scaleBy → maximum divide(v, lookup(f, factors, fallback 0)) (nhc-rental-application)",
  "min, max n, transform yearsSince → minAge, maxAge n (apply-for-national-summer-camp-programme)",
  "gt, lt n, transform yearsSince → minAge n + 1, maxAge n - 1 (jobstart-plus-programme)",
  "min 0, transform daysUntil → dateAfter today",
  "after f with no error → dateAfter f, inclusive false, with the sentence v1 shows (the post-office-redirection recipes)",
  "onOrAfter f → dateAfter f",
  "onOrBefore f, offsetMonths n → dateBefore addMonths(f, n)",
  "minYear n and maxYear with currentYear on a number → minimum n, maximum year(today), and an integer rule with minYear's message (apply-to-the-barbados-youthadvance-corps)",
]);

describe("convertField: v1ToV2's rule rows", () => {
  const rows = Object.entries(v1ToV2.rules);
  it("names every refused row", () => {
    const names = new Set(rows.map(([name]) => name));
    expect([...LATER].filter((name) => !names.has(name))).toEqual([]);
  });

  it.each(rows.filter(([name]) => !LATER.has(name)))("%s", (_, row) => {
    // A row's choice helper labels the question with its id; the field table
    // keeps v1's label.
    expect(convertField(row.v1)).toEqual({ ...row.v2, label: row.v1.label });
  });

  it.each(rows.filter(([name]) => LATER.has(name)))("refuses %s", (_, row) => {
    expect(() => convertField(row.v1)).toThrow(UnsupportedConstructError);
  });
});
